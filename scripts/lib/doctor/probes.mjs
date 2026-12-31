/**
 * @fileoverview The doctor's probe bodies (consumer-friction-doctor plan
 * §2.3/§2.3a). Every probe calls an EXISTING, already-correct implementation
 * — this module adapts, it never re-implements a check.
 *
 * @module scripts/lib/doctor/probes
 */
import fs from 'node:fs';
import { AUTOCRLF_ENABLED, AUTOCRLF_DISABLED } from '../eol-hazard.mjs';
import path from 'node:path';

import { ALL_GATES, runGates } from '../sync-isolation-verify.mjs';
import { detectPackageManager, displayCommand, displayDlx, playwrightInstallHint, playwrightBootstrapHint } from '../package-manager.mjs';
import { resolveMainWorktree, planHydration, stampNamesCommit, SYNCED_TOOLING_DIR, SYNCED_MANIFEST_PATH } from '../../skills-hydrate.mjs';
import { bootstrapFileState, checkMarkerRemedies, CONSUMER_HYDRATE_NPM_SCRIPT, HYDRATE_BOOTSTRAP_DEST } from '../worktree-preflight.mjs';
import { isSourceRepoRoot } from '../is-source-repo.mjs';
import { readBundleStamp } from '../upstream/commands.mjs';
import { reportToProbeOutcome } from './report.mjs';
import { OPERATING_PROBES } from './operating-fit.mjs';
import { HOST_ENV_PROBE } from './host-env.mjs';
import {
  loadEnv, injectResolvedDbEnv, evaluateAuditSetup, evaluateAuditSupabase,
  evaluatePersonaTest, evaluateGitHub, evaluateEnvProvenance, checkPlaywrightAvailable,
} from '../../check-setup.mjs';
import { SHADOW_REMEDY } from '../env-provenance.mjs';
import {
  STORE_VERDICT, classifyStoreReachability, readStoreSetupPointer, renderStoreDetail, probeStoreReachability,
} from './store-reachability.mjs';
import { scanDrop } from '../telemetry-export/reader.mjs';

// ── sync-isolation-verify gate adapter (§2.3a) ──────────────────────────────
//
// "One call, not eight": `runGates` is invoked ONCE per doctor run (memoised
// per `ctx`) and the batched result is fanned out to one probe per gate, so a
// consumer's upstream report / the disposition ledger can cite the exact
// gate that failed. `gate1` (pre-migration git-status) is migration-only, not
// a health check, and is excluded via `ALL_GATES.filter`.
const SYNC_GATES = ALL_GATES.filter((g) => g !== '1');

const _syncGateCache = new WeakMap();

function computeSyncGateResults(ctx) {
  if (_syncGateCache.has(ctx)) return _syncGateCache.get(ctx);
  const results = runGates({ consumerRoot: ctx.subjectRoot, gates: SYNC_GATES });
  const byGate = new Map();
  // A single-element `[{gate:'preflight', ...}]` means the manifest itself
  // could not be loaded — every requested gate is `unknown`, not just the
  // first, because none of them could actually run.
  if (results.length === 1 && results[0].gate === 'preflight') {
    for (const g of SYNC_GATES) byGate.set(g, { gate: g, pass: null, error: results[0].error });
  } else {
    for (const r of results) byGate.set(r.gate, r);
  }
  _syncGateCache.set(ctx, byGate);
  return byGate;
}

/** `npx` / `pnpm dlx` / … for `spec`, in the dialect of the repository being examined. */
function dlxHint(root, argv) {
  return displayDlx(detectPackageManager(root).name, argv);
}

/** "Run your skills:hydrate script", spelled for this repository. */
function runScriptFix(script) {
  return (ctx) => `Run: ${displayCommand(detectPackageManager(ctx.subjectRoot).name, ['run', script])}`;
}

/** A repository that has no package.json at all. An unreadable one is not absent, and stays the npm script's business. */
function hasNoPackageJson(root) {
  try { fs.lstatSync(path.join(root, 'package.json')); return false; } catch (err) { return err.code === 'ENOENT'; }
}
const BOOTSTRAP_COMMAND = `node ${HYDRATE_BOOTSTRAP_DEST}`;

/** `hydration/remedy-missing` where no npm script can exist: the remedy is the committed bootstrap file itself. */
function bootstrapOnlyVerdict(root) {
  const state = bootstrapFileState(root);
  if (state === 'committed') {
    return { status: 'not_applicable', fix: `In a new worktree, run: ${BOOTSTRAP_COMMAND}`,
      detail: `no package.json here, so no script entry is needed: a new worktree runs ${BOOTSTRAP_COMMAND}` };
  }
  if (state === 'unknown') {
    return { status: 'unknown', fix: 'Fix git in this folder, then run the doctor again.',
      detail: `git could not say whether HEAD carries ${HYDRATE_BOOTSTRAP_DEST}, so whether a new worktree gets the remedy is not established.` };
  }
  return state === 'missing'
    ? { status: 'fail', fix: `Re-sync to write ${HYDRATE_BOOTSTRAP_DEST}, then commit it.`, detail: `${HYDRATE_BOOTSTRAP_DEST} is not in this checkout, so a new worktree cannot fetch the synced tooling` }
    : { status: 'fail', fix: `Commit ${HYDRATE_BOOTSTRAP_DEST} with the rest of the sync output.`, detail: `${HYDRATE_BOOTSTRAP_DEST} is not committed as it is here, so a worktree made from HEAD lacks it or gets an older one` };
}

/** The bundle being diagnosed (a fork re-syncs from itself), as a `github:` spec. */
const bundleSpec = (bundleRoot) => `github:${resolveBundleGithubSpec(bundleRoot)}`;

/**
 * `consumerLayout`: the gate asserts the isolated layout a sync creates in a CONSUMER. The source repo never has it
 * (its tooling is tracked at scripts/), so there it is not applicable; "re-sync" would install the bundle over itself.
 */
function syncGateProbe({ gate, id, title, fix, resync = false, consumerLayout = false }) {
  return {
    id, title, class: 'repo',
    fix: resync ? `${fix} From the repository root, run the bundle's github: spec on . with your package manager's one-off runner.` : fix,
    ...(resync && { fixFor: (ctx) => `${fix} From the repository root, run: ${dlxHint(ctx.subjectRoot, [bundleSpec(ctx.bundleRoot), '.'])}` }),
    run(ctx) {
      const inSourceRepo = isSourceRepoRoot(ctx.subjectRoot);
      if (inSourceRepo && consumerLayout) {
        return { status: 'not_applicable', detail: 'source repo — this checks the layout a sync creates in a consumer' };
      }
      const r = computeSyncGateResults(ctx).get(gate);
      if (!r) return { status: 'error', detail: `gate ${gate} missing from runGates output` };
      // The source repo's manifest is a gitignored by-product of its own syncs, so a fresh checkout has none.
      if (r.pass === null && inSourceRepo) {
        return { status: 'not_applicable', detail: `source repo — not measured, no usable sync manifest here: ${r.error}` };
      }
      // A missing/unreadable manifest means this class:'repo' check could not
      // run at all — round-3 audit H4: mapping this to 'unknown' let it slip
      // past --gate's fail/error-only predicate, so a consumer with no sync
      // manifest (never hydrated) got a CLEAN gate despite zero sync checks
      // having actually executed. An un-hydrated consumer is exactly the
      // friction this doctor exists to catch, so this is a real fail, not an
      // indeterminate n/a.
      if (r.pass === null) return { status: 'fail', detail: `manifest unreadable: ${r.error}` };
      if (r.pass) return { status: 'pass', detail: '' };
      return {
        status: 'fail',
        detail: r.error || (r.details ? JSON.stringify(r.details).slice(0, 300) : `gate ${gate} failed`),
      };
    },
  };
}

const SYNC_ISOLATION_PROBES = [
  syncGateProbe({
    gate: '2A', id: 'sync/tracked-diff-whitelist', title: 'Tracked-diff whitelist (sync gate 2A)',
    fix: 'Review the flagged tracked-file diffs against docs/runbooks/consumer-adoption.md, then re-sync.',
  }),
  syncGateProbe({
    gate: '2B', id: 'sync/manifest-hydration', title: 'Manifest -> disk hydration (sync gate 2B)',
    fix: 'Re-sync.', resync: true,
  }),
  syncGateProbe({
    gate: '2C', id: 'sync/orphaned-tooling', title: 'Orphaned synced tooling (sync gate 2C)',
    fix: 'Delete the orphaned files under scripts/.claude-skills/ not present in scripts/.sync-manifest.json, or re-sync.',
  }),
  syncGateProbe({
    gate: '3', id: 'sync/stale-paths', consumerLayout: true, title: 'Stale-path / ownership (sync gate 3)',
    fix: 'Re-sync to reconcile ownership.', resync: true,
  }),
  syncGateProbe({
    gate: '4', id: 'sync/fresh-clone-contract', consumerLayout: true, title: 'Fresh-clone executable contract (sync gate 4)',
    fix: 'Re-sync — a file required for a fresh clone to run is missing or broken.', resync: true,
  }),
  syncGateProbe({
    gate: '5', id: 'sync/npm-script-reconciliation', title: 'npm-script reconciliation (sync gate 5)',
    fix: 'Update package.json scripts to reference scripts/.claude-skills/ — see docs/runbooks/consumer-adoption.md Step 7.',
  }),
  syncGateProbe({
    gate: '6', id: 'sync/manifest-layout', consumerLayout: true, title: 'Manifest layout === isolated (sync gate 6)',
    fix: 'Run the isolated-layout migration recipe in docs/runbooks/consumer-adoption.md "One-time migration recipe".',
  }),
  syncGateProbe({
    gate: '7', id: 'sync/gitignore-managed-block', consumerLayout: true, title: '.gitignore managed block (sync gate 7)',
    fix: 'Re-sync to restore the managed .gitignore block.', resync: true,
  }),
  syncGateProbe({
    gate: '8', id: 'sync/skill-surface-shadowing', title: 'Skill-surface shadowing (sync gate 8)',
    fix: 'Remove the shadowing skill directory named in the finding detail — see docs/reference/skill-surface-ownership.md.',
  }),
  syncGateProbe({
    gate: '9', id: 'sync/skill-frontmatter-layout', title: 'Inert SKILL.md frontmatter declaration (sync gate 9)',
    fix: 'Dedent the named key to column 0 of the SKILL.md frontmatter (indented under `description: |` it is parsed as text and silently stops applying); re-sync if the file is bundle-owned; delete the directory if the skill is no longer shipped.',
  }),
  syncGateProbe({
    gate: '10', id: 'sync/mcp-managed-parity', title: 'MCP parity on the managed servers (sync gate 10)',
    fix: 'Re-sync so .mcp.json and .vscode/mcp.json agree on the managed servers (MCP_PARITY_MISMATCH / MCP_PARITY_UNMEASURED), or declare the divergence in .sync-overrides.json.', resync: true,
  }),
];

// ── New probe: worktree hydration (§2.3a) ───────────────────────────────────

/**
 * Round-5 audit M12: distinguishes "no package.json" (a legitimate, silent
 * `name:null`) from "package.json exists but could not be read/parsed" (a
 * repo-integrity problem the probe should SURFACE, not quietly treat the
 * same as absence). `planHydration` itself only ever compares `name` by
 * string equality, so this keeps that contract unchanged — the error is
 * carried alongside, for the CALLER to decide whether it matters.
 * @returns {{name: string|null, error: string|null}}
 */
function readPackageName(cwd) {
  const file = path.join(cwd, 'package.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    return { name: null, error: err.code === 'ENOENT' ? null : `could not read ${file}: ${err.message}` };
  }
  try {
    return { name: JSON.parse(raw).name ?? null, error: null };
  } catch (err) {
    return { name: null, error: `${file} is not valid JSON: ${err.message}` };
  }
}

function computeHydrationPlan(ctx) {
  const cwd = ctx.subjectRoot;
  const run = (cmd, args) => ctx.exec(cmd, args);
  const mainWorktree = resolveMainWorktree(run);
  const src = mainWorktree ? path.resolve(mainWorktree, SYNCED_TOOLING_DIR) : null;
  const { name: packageName, error: packageNameError } = readPackageName(cwd);
  // A stamp that does not parse or names no commit is refused by the bootstrap, so the probe reads it
  // as absent too (audit R6 M1) — through the same helper skills-hydrate.mjs uses (final-gate G1).
  const plan = planHydration({
    cwd, mainWorktree, packageName,
    sourceExists: src ? fs.existsSync(src) : false,
    manifestExists: mainWorktree ? stampNamesCommit(path.resolve(mainWorktree, SYNCED_MANIFEST_PATH)) : false,
  });
  return packageNameError ? { ...plan, packageNameError } : plan;
}

const HYDRATION_PROBES = [
  {
    id: 'hydration/tooling-absent',
    title: 'Synced tooling present in this worktree',
    class: 'repo',
    // Static string (D8/registry schema — see machine/playwright-browser's
    // comment on why): names the package.json SCRIPT to run, not a package
    // manager's own binary, so "npm run" is a stand-in for "your package
    // manager's run-script form" (round-3 audit M2/M12) — pnpm/yarn/bun all
    // read the same scripts/skills:hydrate entry, just invoked differently.
    fix: 'Run your package manager\'s "skills:hydrate" script.',
    fixFor: (ctx) => (hasNoPackageJson(ctx.subjectRoot) ? `Run: ${BOOTSTRAP_COMMAND}` : runScriptFix('skills:hydrate')(ctx)),
    run(ctx) {
      const plan = computeHydrationPlan(ctx);
      // Round-5 audit M12: a package.json that exists but couldn't be
      // read/parsed is a repo-integrity problem, not "no package name" —
      // it FAILS the probe (an `unknown` passes --gate), rather than falling through to
      // whatever hydration verdict a null name happens to produce.
      if (plan.packageNameError) return { status: 'fail', detail: plan.packageNameError };
      if (plan.code === 'source-repo') return { status: 'not_applicable', detail: plan.message };
      if (plan.code === 'main-checkout') return { status: 'pass', detail: plan.message };
      if (plan.code === 'no-git' || plan.code === 'no-tooling-in-main' || plan.code === 'no-stamp') {
        return { status: 'unknown', detail: plan.message };
      }
      // code === 'hydrated': a linked worktree whose tooling tree is absent.
      return { status: 'fail', detail: plan.message };
    },
  },
  {
    id: 'hydration/remedy-missing',
    title: 'package.json defines skills:hydrate (the worktree-preflight remedy)',
    class: 'repo',
    fix: CONSUMER_HYDRATE_NPM_SCRIPT,
    run(ctx) {
      const plan = computeHydrationPlan(ctx);
      if (plan.packageNameError) return { status: 'fail', detail: plan.packageNameError };
      if (plan.code === 'source-repo') {
        return { status: 'not_applicable', detail: 'source repo — tooling is tracked, no remedy needed' };
      }
      if (hasNoPackageJson(ctx.subjectRoot)) return bootstrapOnlyVerdict(ctx.subjectRoot);
      const res = checkMarkerRemedies(ctx.subjectRoot);
      if (res.ok && res.bootstrapCommitUnknown?.length > 0) {
        return {
          status: 'unknown',
          detail: `git could not say whether HEAD carries ${HYDRATE_BOOTSTRAP_DEST} and the "${res.bootstrapCommitUnknown.join('", "')}" entry, `
            + 'so whether a new worktree gets the remedy is not established.',
        };
      }
      if (res.ok) return { status: 'pass', detail: '' };
      const named = (list) => `"${list.join('", "')}"`;
      if (res.missing.length === 0 && res.circular.length === 0 && res.bootstrapMissing?.length > 0) {
        return {
          status: 'fail',
          detail: `${named(res.bootstrapMissing)} runs ${HYDRATE_BOOTSTRAP_DEST}, which is not in this checkout. Re-sync to write it, `
            + 'then commit it with the rest of the sync output.',
        };
      }
      if (res.missing.length === 0 && res.circular.length === 0 && res.bootstrapUncommitted?.length > 0) {
        return {
          status: 'fail',
          detail: `${named(res.bootstrapUncommitted)} is not what a worktree made from HEAD receives: ${HYDRATE_BOOTSTRAP_DEST} `
            + 'or the package.json entry is not committed. Commit both, or new worktrees run the old remedy (or none).',
        };
      }
      if (res.missing.length === 0 && res.circular.length === 0 && res.stampless?.length > 0) {
        return {
          status: 'fail',
          detail: `"${res.stampless.join('", "')}" copies scripts/.claude-skills/ but never scripts/.sync-manifest.json (a pre-stamp copy `
            + 'of the canonical entry), so every worktree it hydrates has NO bundle stamp and re-running it cannot add one. '
            + 'Replace it with the canonical entry.',
        };
      }
      if (res.missing.length === 0 && res.circular.length === 0 && res.outdated?.length > 0) {
        return {
          status: 'fail',
          detail: `${named(res.outdated)} is a retired inline copy of the canonical entry: it hydrates without a valid bundle stamp `
            + 'and copies and deletes through a junction or symlink. Replace it with the one-line entry, which runs the tracked '
            + `${HYDRATE_BOOTSTRAP_DEST} the sync keeps current.`,
        };
      }
      if (res.missing.length === 0) {
        return {
          status: 'fail',
          detail: `"${res.circular.join('", "')}" runs a file inside the gitignored scripts/.claude-skills/ tree it `
            + 'exists to copy — it dies on MODULE_NOT_FOUND in a fresh linked worktree. Replace it with the self-contained entry.',
        };
      }
      return {
        status: 'fail',
        detail: `package.json defines no "${res.missing.join('", "')}" script — the worktree-preflight `
          + 'marker names a remedy this repo cannot run.',
      };
    },
  },
];

// ── New probe: package-manager identity (§2.3a) ─────────────────────────────

const PACKAGE_MANAGER_PROBE = {
  id: 'env/package-manager',
  title: 'Package-manager identity',
  class: 'repo',
  fix: 'Declare "packageManager" in package.json (see https://nodejs.org/api/packages.html#packagemanager) rather than relying on lockfile guessing.',
  run(ctx) {
    const det = detectPackageManager(ctx.subjectRoot);
    if (det.invalidDeclaration) {
      return {
        status: 'fail',
        detail: `package.json's "packageManager" field does not parse (candidates on disk: ${det.candidates.join(', ') || 'none'})`,
      };
    }
    if (det.ambiguous) {
      return {
        status: 'warn',
        detail: `multiple lockfiles present with no "packageManager" field (${det.candidates.join(', ')}) — `
          + `defaulting to ${det.name} would risk corrupting one tree`,
      };
    }
    return { status: 'pass', detail: `${det.name} (source: ${det.source})` };
  },
};

// ── check-setup adapters (§2.3a) ────────────────────────────────────────────

function checkSetupProbe({ id, title, fix, evaluate, needsDb = false, cls = 'repo' }) {
  return {
    id, title, class: cls, fix,
    async run(ctx) {
      const env = loadEnv(ctx.subjectRoot);
      if (needsDb) injectResolvedDbEnv(env, ctx.subjectRoot);
      let result;
      try {
        result = await evaluate(env, ctx.subjectRoot);
      } catch (err) {
        return { status: 'error', detail: `adapter threw: ${err?.message ?? err}` };
      }
      return reportToProbeOutcome(result);
    },
  };
}

const CHECK_SETUP_PROBES = [
  checkSetupProbe({
    id: 'setup/audit-api-keys',
    title: 'Audit-loop API keys (OpenAI/Gemini/Anthropic/Azure)',
    fix: 'Add the missing key(s) to .env — see the finding detail for which.',
    evaluate: (env, repoPath) => evaluateAuditSetup(env, repoPath),
  }),
  checkSetupProbe({
    id: 'setup/audit-supabase',
    title: 'Audit-loop Postgres store (AUDIT_DB_URL + tables)',
    fix: 'Set AUDIT_DB_URL in .env and run `node scripts/setup-postgres.mjs --migrate` (see the finding detail).',
    evaluate: (env, repoPath) => evaluateAuditSupabase(env, repoPath),
    needsDb: true,
  }),
  checkSetupProbe({
    id: 'setup/persona-test-tables',
    title: 'Persona-test Postgres tables',
    fix: 'Set AUDIT_DB_URL in .env and run `node scripts/setup-postgres.mjs --migrate` (see the finding detail).',
    evaluate: (env, repoPath) => evaluatePersonaTest(env, repoPath),
    needsDb: true,
  }),
  checkSetupProbe({
    id: 'machine/github-permissions',
    title: 'GitHub token source + read-only permission probe',
    // `class: 'machine'`, deliberately: what this reads is a MACHINE/account
    // fact (which token your shell, your .env and `gh`'s keyring hold, and
    // what GitHub grants it) — not repo state. Gate level follows the kind of
    // state read: repo state may block a push, machine state may only advise.
    // A CI runner with a scoped ephemeral token would otherwise fail a gate
    // for a permission its human operator never needs.
    fix: 'See the finding detail: it names the missing permission, the endpoint that needs it, and which token source was used.',
    evaluate: (env, repoPath) => evaluateGitHub(env, repoPath),
    cls: 'machine',
  }),
  checkSetupProbe({
    id: 'machine/env-selector-shadow',
    title: 'Model/deployment selectors: effective source + launch-environment shadowing',
    // `machine`: a shadow lives in the launch environment of THIS machine
    // (a shell export, a user env var), not in the repo.
    fix: SHADOW_REMEDY,
    evaluate: (env, repoPath) => evaluateEnvProvenance(env, repoPath),
    cls: 'machine',
  }),
];

// ── Machine-state probe: audit-store reachability (never gates — D9) ────────

/**
 * Reachability of the store this repo is configured for, as its OWN verdict:
 * reachable / configured-but-unreachable / unconfigured (local-only). `machine`
 * because reachability is a fact about THIS developer's network and tunnel, not
 * repo state, so it advises and never blocks a push. A non-reachable verdict
 * prints the org's committed `.audit-loop/store-setup.json` pointer, if any.
 * `ctx.probeStore` is the test seam; it defaults to one real, bounded attempt.
 */
const STORE_REACHABILITY_PROBE = {
  id: 'machine/store-reachability',
  title: 'Audit store reachability (reachable / configured-but-unreachable / unconfigured)',
  class: 'machine',
  fix: 'Follow the setup pointer in the finding detail (.audit-loop/store-setup.json), or set AUDIT_DB_URL and start the store/tunnel it names.',
  async run(ctx) {
    const probe = ctx.probeStore ?? (() => probeStoreReachability({
      subjectRoot: ctx.subjectRoot, loadEnv, injectResolvedDbEnv,
    }));
    const connect = await probe();
    const verdict = classifyStoreReachability(connect);
    const pointer = readStoreSetupPointer(ctx.subjectRoot, ctx.fs);
    return {
      status: verdict === STORE_VERDICT.REACHABLE ? 'pass' : 'warn',
      detail: renderStoreDetail(verdict, pointer, connect),
    };
  },
};

// ── Machine-state probe: telemetry export freshness (never gates — D9) ──────

/**
 * For a consumer that OPTED IN to the telemetry export (docs/plans/private-store-telemetry-path.md): has it
 * actually been exporting? Not configured is `not_applicable` — the feature is off by default and silence is
 * correct. Configured, the verdict follows the newest valid export for this alias in the drop directory:
 * within 8 days (a weekly cadence plus a day's grace) is a pass; older, absent or unreadable is a warning that
 * says which — "overdue" and "never exported" are different facts, and an unreadable drop is neither.
 */
const TELEMETRY_EXPORT_PROBE = {
  id: 'machine/telemetry-export',
  title: 'Telemetry export freshness (opt-in)',
  class: 'machine',
  fix: 'Run the exporter (`node scripts/telemetry-export.mjs`, see docs/runbooks/telemetry-export.md) or enable the weekly maintenance check; then re-run the doctor.',
  async run(ctx) {
    const env = loadEnv(ctx.subjectRoot);
    const alias = (process.env.TELEMETRY_CONSUMER_ALIAS || env.TELEMETRY_CONSUMER_ALIAS || '').trim();
    const dropRaw = (process.env.TELEMETRY_DROP_DIR || env.TELEMETRY_DROP_DIR || '').trim();
    // A relative path in the SUBJECT's own .env means relative to the subject, not to wherever the doctor runs.
    const dropDir = dropRaw ? path.resolve(ctx.subjectRoot, dropRaw) : '';
    if (!alias && !dropDir) return { status: 'not_applicable', detail: 'telemetry export is not configured (opt-in; off by default)' };
    if (!alias || !dropDir) {
      return { status: 'warn', detail: `telemetry export is half-configured: ${alias ? 'TELEMETRY_DROP_DIR' : 'TELEMETRY_CONSUMER_ALIAS'} is missing` };
    }
    const scan = (ctx.scanTelemetryDrop ?? scanDrop)({ dropDir, expected: [{ alias, cadence: 'on-demand' }], now: new Date() });
    const a = scan.aliases[0];
    if (a.state === 'drop-unreadable' || a.state === 'scan-incomplete') {
      return { status: 'warn', detail: `could not read the drop directory (${scan.scanError ?? a.reason ?? a.state}) — export freshness is unknown, not overdue` };
    }
    if (a.state === 'never-received') return { status: 'warn', detail: 'no export has ever been written for this alias — run the exporter' };
    if (a.state === 'rejected') return { status: 'warn', detail: `only rejected files found (newest: ${a.latestRejected?.reason ?? 'unknown'}) — nothing valid has been exported` };
    // Only `received` carries a valid, parsed export: anything else (a state this probe does not know, a missing or
    // unparseable timestamp) is reported as unknown, never waved through as healthy.
    const hours = (Date.now() - Date.parse(a.generatedAt)) / 3_600_000;
    if (a.state !== 'received' || !Number.isFinite(hours)) return { status: 'unknown', detail: `could not judge export freshness (state ${a.state})` };
    if (hours > TELEMETRY_OVERDUE_HOURS) return { status: 'warn', detail: `export overdue: the newest valid export is ${a.ageDays} day(s) old (weekly cadence + one day of grace)` };
    return { status: 'pass', detail: `last export ${a.ageDays} day(s) ago` };
  },
};
const TELEMETRY_OVERDUE_HOURS = 8 * 24;

// ── Machine-state probe: browser (never gates — D9) ─────────────────────────

const BROWSER_PROBE = {
  id: 'machine/playwright-browser',
  title: 'Playwright + Chromium (browser-driven UX lenses)',
  class: 'machine',
  // Static fallback only — a probe's `fix` is a registration-time string
  // (D8/registry schema), fixed before `ctx.subjectRoot` exists to detect a
  // package manager from. `run()` below computes the real,
  // package-manager-correct hint and puts it in `detail`, which is what the
  // human/JSON report actually surfaces (round-3 audit M2/M12: this fix
  // string previously claimed the detail carried this but the code never
  // actually called playwrightInstallHint/playwrightBootstrapHint).
  fix: 'Install the Playwright chromium browser (see the finding detail for the command).',
  fixFor: (ctx) => playwrightInstallHint(ctx.subjectRoot),
  async run(ctx) {
    const pw = await checkPlaywrightAvailable();
    if (!pw.available) {
      return { status: 'warn', detail: `Playwright unavailable — ${pw.reason} — run: ${playwrightBootstrapHint(ctx.subjectRoot)}` };
    }
    if (!pw.browserBinary) {
      return { status: 'warn', detail: `Chromium binary not detected — ${pw.reason} — run: ${playwrightInstallHint(ctx.subjectRoot)}` };
    }
    return { status: 'pass', detail: pw.version || '(installed)' };
  },
};

// ── Machine-state probe: git's checkout EOL filter (never gates — D9) ───────

// `AUTOCRLF_ENABLED` / `AUTOCRLF_DISABLED` live in lib/eol-hazard.mjs — one
// parser for git's bool spellings, shared with the worktree CRLF-hazard check.

/**
 * Read one git config key together with the FILE it came from, without
 * throwing when the key is simply unset.
 *
 * `--show-origin` rather than a bare `--get` is the entire point of this
 * helper. On Windows `git config --get core.autocrlf` answers `true` with exit
 * 0 in every repo — because Git for Windows writes it into the SYSTEM config
 * (`C:/Program Files/Git/etc/gitconfig`) at install time. Without the origin
 * the value reads as a repo-local setting and sends whoever is debugging it
 * looking for a cause in the repo, which is not where the fix lives.
 *
 * @param {object} ctx doctor context (`exec` runs in `subjectRoot`)
 * @param {string} key config key
 * @returns {{set: true, value: string, origin: string} | {set: false} | {error: string}}
 */
function readGitConfigWithOrigin(ctx, key) {
  let out;
  try {
    out = ctx.exec('git', ['config', '--show-origin', '--get', key]);
  } catch (err) {
    // `git config --get` exits 1 for an unset key — an ordinary answer, not a
    // failure. Anything else (git absent, not a repo) genuinely could not be
    // measured and must NOT read as "unset, therefore fine".
    if (err?.status === 1) return { set: false };
    return { error: err?.message ?? String(err) };
  }
  const line = String(out).replace(/\r?\n$/, '');
  if (!line) return { set: false };
  const tab = line.indexOf('\t');
  if (tab < 0) return { set: true, value: line.trim(), origin: '(origin not reported)' };
  return { set: true, value: line.slice(tab + 1).trim(), origin: line.slice(0, tab) };
}

const AUTOCRLF_PROBE = {
  id: 'machine/git-autocrlf',
  title: 'git core.autocrlf (checkout line-ending filter)',
  // `class: 'machine'`, deliberately — and this holds even when the value comes
  // from the repo's own `.git/config`, because that file is NOT committed.
  // Gate level follows the KIND of state read: nothing here is committed-or-
  // derivable, so it may advise and must never block a push.
  class: 'machine',
  fix: 'git config --global core.autocrlf input — `input` rather than `false`, so working files that are already CRLF do not start reading as modified against an LF index.',
  run(ctx) {
    const cfg = readGitConfigWithOrigin(ctx, 'core.autocrlf');
    if (cfg.error) {
      return { status: 'unknown', detail: `could not read core.autocrlf: ${cfg.error}` };
    }
    if (!cfg.set) {
      return { status: 'pass', detail: 'unset — git\'s built-in default is false, so checkout does not rewrite line endings' };
    }
    const value = cfg.value.toLowerCase();
    if (value === 'input' || AUTOCRLF_DISABLED.has(value)) {
      return { status: 'pass', detail: `${cfg.value} (from ${cfg.origin}) — checkout does not rewrite line endings` };
    }
    if (AUTOCRLF_ENABLED.has(value)) {
      return {
        status: 'warn',
        detail: `${cfg.value} (from ${cfg.origin}) — git rewrites LF to CRLF at checkout for every path no `
          + '.gitattributes pins. This bundle\'s own surfaces are immune (the sync writes LF and pins them '
          + '`text eol=lf`), but any other tool that clones a repo and copies its working-tree bytes will '
          + 'deliver CRLF — measured 2026-09-02, that is how `npx skills add` put 41 CRLF files into a consumer.',
      };
    }
    return { status: 'unknown', detail: `unrecognised value ${JSON.stringify(cfg.value)} (from ${cfg.origin}) — cannot say what checkout will do` };
  },
};

// ── Machine-state probes that name a command rather than importing it ──────
//
// `runner:doctor` and `azure:doctor --routes` are their own CLIs, reading
// machine state (a `gh` identity's runner-provisioning rights; live Azure
// route probes), and `azure:doctor --fix` WRITES a `.env` — folding a writer
// into a diagnostic is the over-engineering cliff §2.1 rejects. Registered so
// they still SHOW UP in one report; never called, never gated (class:'machine').

const NAMED_COMMAND_PROBES = [
  {
    id: 'machine/runner-doctor',
    title: 'GitHub Actions self-hosted runner feasibility',
    class: 'machine',
    fix: 'Run your package manager\'s "runner:doctor" script.',
    fixFor: runScriptFix('runner:doctor'),
    run: () => ({ status: 'not_applicable', detail: 'run the "runner:doctor" script yourself — reads your own gh identity' }),
  },
  {
    id: 'machine/azure-routes',
    title: 'Azure work-profile routes + credentials',
    class: 'machine',
    fix: 'Run your package manager\'s "azure:routes" script.',
    fixFor: runScriptFix('azure:routes'),
    run: () => ({ status: 'not_applicable', detail: 'run the "azure:routes" script yourself — only relevant under the Azure work profile' }),
  },
];

// ── Bundle provenance (§2.6) ─────────────────────────────────────────────────

/**
 * `owner/repo` for the npx `github:` bootstrap spec, derived from the
 * BUNDLE's own `package.json.repository.url` — never hardcoded (round-5
 * audit M18: a fork with a different `repository` would otherwise get a
 * remediation command pointing at the WRONG upstream). Resolved from
 * `bundleRoot` (this running copy's own root), not `ctx.subjectRoot` — the
 * bootstrap source is a property of the CODE, not of the repo being
 * diagnosed. Falls back to this project's own known slug only if resolution
 * genuinely fails (missing/malformed package.json, non-GitHub repository) —
 * a probe must still emit SOME actionable command rather than none.
 */
export function resolveBundleGithubSpec(bundleRoot) {
  const FALLBACK = 'Lbstrydom/claude-engineering-skills';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(bundleRoot, 'package.json'), 'utf-8'));
    const raw = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url;
    const m = /github\.com[:/]([^/]+)\/([^/.]+)/.exec(String(raw || ''));
    return m ? `${m[1]}/${m[2]}` : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

const PROVENANCE_PROBE = {
  id: 'provenance/bundle-mismatch',
  title: 'Installed bundle matches the consumer\'s last-synced manifest SHA',
  class: 'repo',
  fix: 'Re-run the installer at the consumer\'s currently-synced SHA (see the finding detail for the exact command), or see docs/runbooks/consumer-adoption.md\'s fresh-install recipe if no synced SHA is on record.',
  run(ctx) {
    // Only meaningful when `install.mjs doctor` resolved a fresh stage-1 SHA
    // for THIS invocation — a directly-invoked doctor has nothing new to
    // compare its own manifest against.
    if (!ctx.resolvedBundleSha) {
      return { status: 'not_applicable', detail: 'not invoked via `install.mjs doctor` — no newly-resolved bundle SHA to compare' };
    }
    const stamp = readBundleStamp(ctx.subjectRoot);
    if (!stamp?.commitSha) {
      return { status: 'unknown', detail: 'scripts/.sync-manifest.json has no commitSha on record — cannot compare' };
    }
    if (stamp.commitSha === ctx.resolvedBundleSha) {
      return { status: 'pass', detail: `bundle at ${ctx.resolvedBundleSha.slice(0, 12)}` };
    }
    return {
      status: 'warn',
      detail: `resolved bundle ${ctx.resolvedBundleSha.slice(0, 12)} != consumer's synced SHA `
        + `${stamp.commitSha.slice(0, 12)} — to re-sync at the consumer's own recorded SHA: `
        + dlxHint(ctx.subjectRoot, [`${bundleSpec(ctx.bundleRoot)}#${stamp.commitSha}`, ctx.subjectRoot]),
    };
  },
};

/** Every probe, in registration order. */
export const PROBES = [
  ...HYDRATION_PROBES,
  PACKAGE_MANAGER_PROBE,
  ...SYNC_ISOLATION_PROBES,
  ...CHECK_SETUP_PROBES,
  STORE_REACHABILITY_PROBE,
  TELEMETRY_EXPORT_PROBE,
  BROWSER_PROBE,
  AUTOCRLF_PROBE,
  HOST_ENV_PROBE,
  ...NAMED_COMMAND_PROBES,
  PROVENANCE_PROBE,
  // Recommend-only measurements of the shipped fleet/gate constants (class:'machine', so they can never gate).
  ...OPERATING_PROBES,
];
