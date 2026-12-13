/**
 * @fileoverview /fleet configuration: optional keys in a consumer-owned
 * `.fleet.json` at the repo root, each reported with where it came from.
 *
 *  - `baseBranch`   config > origin/HEAD > fallback `main`; a BRANCH name (a
 *                   remote-tracking name like `origin/main` is refused)
 *  - `testCommand`  a string (sugar for ONE pre-land tier named `default`) or
 *                   `{tiers:[...]}`; default `npm test` when package.json has a
 *                   real `scripts.test`, else none (`land` refuses)
 *  - `mergeMethod`  `pr` (default) | `direct-squash` | `direct-merge`
 *  - `checks`       the extension hook (§2b)
 *  - `hotFiles`     claim-grammar patterns for files nearly every branch touches
 *                   (ratchet baselines, debt ledgers): overlaps made only of them
 *                   are disclosed, never counted as conflicts, never blocking
 *  - `hideIdleAfterDays` the default `status` view hides an untracked branch with
 *                   no commit for this many days (default 14; `--all` shows it)
 *  - `staleWorktreeDays` unregistered work idle longer than this many days is
 *                   "possibly abandoned" in `status` and the footer (default 3)
 *  - `sharedSurfaces` `{globs?, run?}`: files whose change a targeted test run cannot vouch for (default `tests/helpers/**`,
 *                   `tests/fixtures/**`; `globs: []` is off); `ready` and `next` recommend `run` (an argv) first. Advice only.
 *  - `fullSuite`    `session` (default) | `train`: with `train`, sessions defer the
 *                   full suite and `fleet land` is the one full-suite run
 *
 * Validation is strict (`z.strictObject`): an unknown key is an error NAMING it.
 * Commands are argv arrays only — a shell string in a tier or a check is a
 * config error; the one exception is a plain-string `testCommand`, which is
 * argv-split when it holds no shell metacharacters and otherwise carried as a
 * single shell command flagged `shell:true`.
 *
 * Two layers: `parseFleetConfig` is pure (tested without git); `resolveConfig`
 * adds the repo lookups and throws `ConfigError` listing every problem.
 *
 * Plan: docs/plans/fleet-multi-session-coordination.md §2 Config, §2b, §7 (Phase 3).
 *
 * @module scripts/lib/fleet/config
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { runGit, gitCommonDir, repoToplevel } from './git-facts.mjs';
import { DEFAULT_SHARED_GLOBS } from './shared-surface.mjs';
import { DEFAULT_IDLE_DAYS, DEFAULT_STALE_WORKTREE_DAYS, validateClaimPattern } from './overlap.mjs';
import { DEFAULT_GIT_TIMEOUT_MS, GIT_TIMEOUT_BOUNDS, MAX_TIMER_MS, MERGE_METHODS, NoteSchema, TIER_NAME_RE, TierSchema as PersistedTierSchema, argvSchema, isInside } from './contracts.mjs';

export { MERGE_METHODS };
const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./\\-]+$/;
const NPM_PLACEHOLDER = /no test specified/;

export class ConfigError extends Error {
  /** @param {string[]} errors */
  constructor(errors) {
    super(`invalid fleet config:\n  - ${errors.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.errors = errors;
  }
}

const timeout = () => z.number().int().positive().max(MAX_TIMER_MS, `must be at most ${MAX_TIMER_MS} ms (Node's timer limit)`);
export const MAX_HOT_FILES = 200;
/** `archive-check` ignores these gitignored trees by default: regenerable, never a deliverable. */
// `.claude/settings.local.json`: the harness writes it into every worktree it creates, so without it every worktree would read as
// holding work nobody can recreate. It is the ONE file named, not `.claude/**`: a repo's own scratch beside it (a journal in
// `.claude/tmp/`) is not the harness's to declare regenerable, and a repo that wants it excused says so in its own config.
export const DEFAULT_ARCHIVE_IGNORE = Object.freeze(['node_modules/**', 'scripts/.claude-skills/**', '.claude/settings.local.json']);
/** `land --serial`: how long one PR may wait for its required checks. */
export const DEFAULT_SERIAL_TIMEOUT_MS = 60 * 60 * 1000;
/** `.fleet.json` `pruneAlert`: `fleet next` prints an ASK once the cached prune count crosses either number (docs/plans/fleet-hygiene.md §1.2). */
export const DEFAULT_PRUNE_ALERT = Object.freeze({ removable: 25, worktrees: 30 });
export const FULL_SUITE_MODES = Object.freeze(['session', 'train']);
/** `.fleet.json` `landing`: `pr` (default, a PR per chip) or `rollup` (chips push a branch and `fleet ready`; the coordinator lands them as ONE PR). */
export const LANDING_MODES = Object.freeze(['pr', 'rollup']);
/** What `next` and `ready` tell a chip under `landing: "rollup"`. */
export const landingRollupLine = (cmd = 'fleet') => `LANDING: this repo lands by rollup (.fleet.json landing: "rollup"): after \`${cmd} ready\` do NOT open a PR; the coordinator lands it with \`${cmd} land --rollup\`.`;
/** The words a session writes in its plan's test log under `fullSuite: "train"` — one spelling, so the log is greppable. */
export const FULL_SUITE_LOG_LINE = 'full suite deferred to the train (fullSuite: train)';
/** What `next` and `ready` tell a session under `fullSuite: "train"`. */
export const fullSuiteDeferredLine = (cmd = 'fleet') => `TESTS: this repo defers the full suite to the train (.fleet.json fullSuite: "train"). Run the targeted and affected-file tests plus the required gates, then \`${cmd} ready\`; do NOT take the heavy slot for a full suite. Write in your plan's test log: "${FULL_SUITE_LOG_LINE}".`;
/**
 * `ctx.config.fullSuite`; `session` only when the key is absent. A config that fails to load throws its ConfigError like
 * every other read of `ctx.config` (audit R1 H5): a malformed `.fleet.json` must never read as "the default mode".
 */
export const fullSuiteOf = (ctx) => ctx.config.fullSuite ?? 'session';
export const landingOf = (ctx) => ctx.config.landing ?? 'pr';
const patternList = (what) => z.array(z.string(), { error: `must be an array of ${what}` }).max(MAX_HOT_FILES).optional();

/** User-facing tier: the persisted tier minus `shell` (only a string testCommand may set it). */
const TierSchema = PersistedTierSchema.omit({ shell: true }).extend({ timeoutMs: timeout().optional() });

const CheckSchema = z.strictObject({
  name: z.string().regex(TIER_NAME_RE, 'must match [a-z0-9][a-z0-9_-]*'),
  script: z.string().min(1, 'script is required').refine((v) => v.trim() !== '', 'script must not be blank'),
  runner: argvSchema().optional(),
  args: z.array(z.string(), { error: 'must be an argv array of strings' }).optional(),
  // `ready` is opt-in: a check listed for it can refuse `fleet ready` (default stays status+land).
  runIn: z.array(z.enum(['status', 'ready', 'land'])).min(1).default(['status', 'land']),
  severity: z.enum(['block', 'warn']).default('warn'),
  timeoutMs: timeout().default(60_000),
  note: NoteSchema.optional(),
});

const TierListSchema = z.strictObject({ tiers: z.array(TierSchema).min(1) });

const FleetFileSchema = z.strictObject({
  baseBranch: z.string().min(1).regex(/^[^\s-][^\s]*$/, 'must not contain whitespace or start with "-"').optional(),
  // string | {tiers} is validated by hand: a z.union reports one opaque "Invalid input" and loses the key.
  testCommand: z.unknown().optional(),
  mergeMethod: z.enum(MERGE_METHODS).optional(),
  checks: z.array(CheckSchema).optional(),
  // Each entry is validated against the claim grammar below (bounded, repo-relative), so hot-file
  // matching and claim matching share one semantics.
  hotFiles: z.array(z.string(), { error: 'must be an array of path patterns' }).max(MAX_HOT_FILES).optional(),
  hideIdleAfterDays: z.number().int('must be a whole number of days').min(1).max(3650).optional(),
  staleWorktreeDays: z.number().int('must be a whole number of days').min(1).max(3650).optional(),
  // An ASSERTION, never the inventory: GitHub (rulesets) defines what is required. Absent = no assertion; ["a","b"] = GitHub must require exactly {a,b}
  // or the run stops with the diff (config-drift); [] = GitHub must require nothing. It never substitutes for an unreadable GitHub answer.
  requiredChecks: z.array(z.string().min(1), { error: 'must be an array of check names' }).max(200).optional(),
  appendOnlyGlobs: patternList('path patterns'),
  restackIgnore: patternList('path patterns'),
  archiveIgnore: patternList('path patterns'),
  // A gh LOGIN NAME (never a token): the signed-in account whose credential the handover's PR probe uses for this repo.
  ghAccount: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/, 'must be a gh login name (letters, digits, - and _)')
    .refine((v) => !/^(gh[pousr]_|github_pat_)/i.test(v), 'looks like a token: ghAccount is a login NAME, never a credential').optional(),
  // false = off; an object overrides either number (a missing one keeps its default). A misspelt key is an error, never inert.
  pruneAlert: z.union([z.literal(false), z.strictObject({
    removable: z.number().int('must be a whole number').min(1).max(100000).optional(),
    worktrees: z.number().int('must be a whole number').min(1).max(100000).optional(),
  })], { error: 'must be false or an object {removable?, worktrees?}' }).optional(),
  serialTimeoutMs: timeout().optional(),
  // The train's own git calls; FLEET_GIT_TIMEOUT_MS (per machine) wins over it (`resolveGitTimeoutMs`).
  gitTimeoutMs: z.number().int('must be a whole number of ms').min(GIT_TIMEOUT_BOUNDS.min).max(GIT_TIMEOUT_BOUNDS.max).optional(),
  // `train`: sessions run targeted + affected tests and the required gates, never the full suite; `fleet land` is the ONE
  // full-suite run (consumer report 2026-11-15, item 1). `session` (default): each session runs it, as before.
  fullSuite: z.enum(FULL_SUITE_MODES).optional(),
  landing: z.enum(LANDING_MODES).optional(),
  sharedSurfaces: z.strictObject({
    globs: z.array(z.string(), { error: 'must be an array of path patterns' }).max(MAX_HOT_FILES).optional(),
    run: argvSchema().optional(),
  }).optional(),
});

const issuePath = (i) => i.path.length ? i.path.join('.') : '(root)';
const describeIssue = (i) => (i.code === 'unrecognized_keys'
  ? `${issuePath(i)}: unknown key ${i.keys.map((k) => JSON.stringify(k)).join(', ')}`
  : `${issuePath(i)}: ${i.message}`);

/**
 * A `script` must be repo-relative and stay inside the repo.
 * @returns {string|null} error message or null
 */
export function validateScriptPath(script) {
  const s = String(script).replace(/\\/g, '/');
  if (s.startsWith('/') || /^[A-Za-z]:/.test(s)) return 'script must be a repo-relative path, not absolute';
  if (s.split('/').includes('..')) return 'script must not escape the repo ("..")';
  return null;
}

/**
 * Normalise a string `testCommand` into one pre-land tier named `default`.
 * Plain words become argv; anything with shell syntax is kept whole and flagged.
 */
export function stringToTier(str) {
  const tokens = str.trim().split(/\s+/);
  // A leading `NAME=value` is shell syntax (an environment assignment), never a program to spawn.
  if (tokens.every((t) => SAFE_TOKEN.test(t)) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) return { name: 'default', stage: 'pre-land', command: tokens };
  return { name: 'default', stage: 'pre-land', command: [str.trim()], shell: true };
}

/**
 * Pure parse + validate of an already-JSON-parsed `.fleet.json`.
 *
 * @param {unknown} raw - parsed file contents (`{}` / undefined when no file)
 * @param {{hasPackageTest?: boolean}} [ctx]
 * @returns {{ok: true, value: {baseBranch: string|null, testCommand: object[], testCommandSource: 'config'|'package.json'|'unset',
 *   mergeMethod: string, mergeMethodSource: 'config'|'default', checks: object[], hotFiles: string[], hideIdleAfterDays: number}}
 *   | {ok: false, errors: string[]}}
 */
export function parseFleetConfig(raw, { hasPackageTest = false } = {}) {
  const parsed = FleetFileSchema.safeParse(raw ?? {});
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map(describeIssue) };
  const cfg = parsed.data;
  const errors = [];

  let tiers; let testCommandSource;
  const tc = cfg.testCommand;
  if (tc !== undefined && typeof tc !== 'string' && (tc === null || typeof tc !== 'object')) {
    return { ok: false, errors: ['testCommand: must be a string or {tiers:[...]}'] };
  }
  if (typeof tc === 'string' && tc.trim() === '') return { ok: false, errors: ['testCommand: must not be empty'] };
  let tierList = null;
  if (tc !== undefined && typeof tc !== 'string') {
    const tl = TierListSchema.safeParse(tc);
    if (!tl.success) return { ok: false, errors: tl.error.issues.map((i) => describeIssue({ ...i, path: ['testCommand', ...i.path] })) };
    tierList = tl.data.tiers;
  }
  if (tc === undefined) {
    tiers = hasPackageTest ? [{ name: 'default', stage: 'pre-land', command: ['npm', 'test'] }] : [];
    testCommandSource = hasPackageTest ? 'package.json' : 'unset';
  } else {
    tiers = tierList ?? [stringToTier(tc)];
    testCommandSource = 'config';
    const names = tiers.map((t) => t.name);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) errors.push(`testCommand.tiers: duplicate tier name "${dup}"`);
    if (!tiers.some((t) => t.stage === 'pre-land')) {
      errors.push('testCommand.tiers: at least one tier must be stage "pre-land" (a train with no pre-land tier would approve having tested nothing)');
    }
  }

  const checks = (cfg.checks ?? []).map((c, i) => {
    const bad = validateScriptPath(c.script);
    if (bad) errors.push(`checks.${i}.script: ${bad}`);
    return { ...c, script: c.script.replace(/\\/g, '/') };
  });
  for (const key of ['hotFiles', 'appendOnlyGlobs', 'restackIgnore', 'archiveIgnore']) {
    (cfg[key] ?? []).forEach((p, i) => {
      const r = validateClaimPattern(p);
      if (!r.ok) errors.push(`${key}.${i}: ${r.reason}`);
    });
  }
  (cfg.sharedSurfaces?.globs ?? []).forEach((p, i) => {
    const r = validateClaimPattern(p);
    if (!r.ok) errors.push(`sharedSurfaces.globs.${i}: ${r.reason}`);
  });
  const cnames = checks.map((c) => c.name);
  const cdup = cnames.find((n, i) => cnames.indexOf(n) !== i);
  if (cdup) errors.push(`checks: duplicate check name "${cdup}"`);

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      baseBranch: cfg.baseBranch ?? null, testCommand: tiers, testCommandSource,
      mergeMethod: cfg.mergeMethod ?? 'pr', mergeMethodSource: cfg.mergeMethod ? 'config' : 'default', checks,
      hotFiles: cfg.hotFiles ?? [], hideIdleAfterDays: cfg.hideIdleAfterDays ?? DEFAULT_IDLE_DAYS,
      staleWorktreeDays: cfg.staleWorktreeDays ?? DEFAULT_STALE_WORKTREE_DAYS,
      ...(cfg.requiredChecks ? { requiredChecks: cfg.requiredChecks } : {}),
      appendOnlyGlobs: cfg.appendOnlyGlobs ?? [], restackIgnore: cfg.restackIgnore ?? [],
      archiveIgnore: cfg.archiveIgnore ?? [...DEFAULT_ARCHIVE_IGNORE], serialTimeoutMs: cfg.serialTimeoutMs ?? DEFAULT_SERIAL_TIMEOUT_MS, ...(cfg.gitTimeoutMs ? { gitTimeoutMs: cfg.gitTimeoutMs } : {}),
      ghAccount: cfg.ghAccount ?? null,
      pruneAlert: cfg.pruneAlert === false ? null : { ...DEFAULT_PRUNE_ALERT, ...(cfg.pruneAlert ?? {}) }, fullSuite: cfg.fullSuite ?? 'session', landing: cfg.landing ?? 'pr',
      sharedSurfaces: { globs: cfg.sharedSurfaces?.globs ?? [...DEFAULT_SHARED_GLOBS], run: cfg.sharedSurfaces?.run ?? null },
    },
  };
}

/**
 * The integration-worktree root must be outside `.git` (test runners and
 * linters refuse to traverse it; nested git misreads the boundary) and outside
 * the repo's tracked tree.
 * @param {string} root
 * @param {{repoRoots: string[], gitDirs: string[]}} where
 * @returns {string|null} error message or null
 */
export function validateWorktreeRoot(root, { repoRoots, gitDirs }) {
  for (const g of gitDirs) if (isInside(root, g)) return `worktree root ${root} is inside the git directory ${g}`;
  for (const r of repoRoots) if (isInside(root, r)) return `worktree root ${root} is inside the repo's working tree ${r}`;
  return null;
}

/** Default root: `<repoRoot>/../.fleet-wt/<repoName>/` (the pinned-worktree sibling precedent). */
export function defaultWorktreeRoot(mainRoot) {
  const resolved = path.resolve(mainRoot);
  return path.join(path.dirname(resolved), '.fleet-wt', path.basename(resolved));
}

/**
 * `baseBranch` names a BRANCH: `land` pushes to `refs/heads/<baseBranch>`, and the
 * overlap measurement already reads its remote-tracking upstream on its own (the
 * fresher of the two). A remote-tracking name such as `origin/main` is therefore
 * refused, naming the branch to write instead - never half-accepted, where one
 * verb would resolve it and another would look for `refs/heads/origin/main`.
 */
function remoteTrackingBaseError(cwd, configured) {
  const exists = (ref) => runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).ok;
  if (exists(`refs/heads/${configured}`) || !exists(`refs/remotes/${configured}`)) return null;
  const branch = configured.slice(configured.indexOf('/') + 1);
  return `.fleet.json baseBranch: ${JSON.stringify(configured)} is a remote-tracking ref, not a branch — set it to ${JSON.stringify(branch)}; fleet already measures overlaps from whichever of ${branch} and ${configured} is fresher`;
}

function resolveBaseBranch(cwd, configured) {
  if (configured) {
    const err = remoteTrackingBaseError(cwd, configured);
    return err ? { error: err } : { baseBranch: configured, source: 'config' };
  }
  const r = runGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], cwd);
  const m = r.ok ? /^origin\/(.+)$/.exec(r.stdout.trim()) : null;
  return m ? { baseBranch: m[1], source: 'origin/HEAD' } : { baseBranch: 'main', source: 'fallback' };
}

function readJsonFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf-8'); } catch (e) { return e.code === 'ENOENT' ? { absent: true } : { error: `cannot read ${file}: ${e.message}` }; }
  try { return { value: JSON.parse(text) }; } catch (e) { return { error: `${file} is not valid JSON: ${e.message}` }; }
}

/**
 * Resolve the effective configuration for the repo containing `cwd`.
 * @param {string} cwd
 * @param {{env?: NodeJS.ProcessEnv}} [opts]
 * @returns {{baseBranch: string, testCommand: object[], mergeMethod: string, checks: object[], worktreeRoot: string,
 *   hotFiles: string[], hideIdleAfterDays: number, staleWorktreeDays: number,
 *   sources: {baseBranch: string, testCommand: string, mergeMethod: string, checks: string, worktreeRoot: string,
 *     hotFiles: string, hideIdleAfterDays: string, staleWorktreeDays: string}}}
 * @throws {ConfigError}
 */
export function resolveConfig(cwd, { env = process.env } = {}) {
  const top = repoToplevel(cwd);
  const common = gitCommonDir(cwd);
  if (!top.ok || !common.ok) throw new ConfigError([`not a git repository: ${top.reason ?? common.reason}`]);

  const file = readJsonFile(path.join(top.dir, '.fleet.json'));
  if (file.error) throw new ConfigError([file.error]);
  const pkg = readJsonFile(path.join(top.dir, 'package.json'));
  const testScript = pkg.value?.scripts?.test;
  const hasPackageTest = typeof testScript === 'string' && testScript.trim() !== '' && !NPM_PLACEHOLDER.test(testScript);

  const parsed = parseFleetConfig(file.value ?? {}, { hasPackageTest });
  if (!parsed.ok) throw new ConfigError(parsed.errors.map((e) => `.fleet.json ${e}`));
  const v = parsed.value;
  const base = resolveBaseBranch(cwd, v.baseBranch);
  if (base.error) throw new ConfigError([base.error]);

  const mainRoot = path.basename(common.dir) === '.git' ? path.dirname(common.dir) : top.dir;
  const fromEnv = typeof env.FLEET_WORKTREE_ROOT === 'string' && env.FLEET_WORKTREE_ROOT.trim() !== '';
  const worktreeRoot = path.resolve(fromEnv ? env.FLEET_WORKTREE_ROOT : defaultWorktreeRoot(mainRoot));
  const rootErr = validateWorktreeRoot(worktreeRoot, { repoRoots: [...new Set([mainRoot, top.dir])], gitDirs: [common.dir] });
  if (rootErr) throw new ConfigError([`${fromEnv ? 'FLEET_WORKTREE_ROOT' : 'worktree root'}: ${rootErr}`]);

  return {
    baseBranch: base.baseBranch, testCommand: v.testCommand, mergeMethod: v.mergeMethod, checks: v.checks, worktreeRoot,
    hotFiles: v.hotFiles, hideIdleAfterDays: v.hideIdleAfterDays, staleWorktreeDays: v.staleWorktreeDays,
    ...(v.requiredChecks ? { requiredChecks: v.requiredChecks } : {}),
    appendOnlyGlobs: v.appendOnlyGlobs, restackIgnore: v.restackIgnore, archiveIgnore: v.archiveIgnore, serialTimeoutMs: v.serialTimeoutMs, ...(v.gitTimeoutMs ? { gitTimeoutMs: v.gitTimeoutMs } : {}), ghAccount: v.ghAccount, pruneAlert: v.pruneAlert, fullSuite: v.fullSuite, landing: v.landing, sharedSurfaces: v.sharedSurfaces,
    sources: {
      baseBranch: base.source, testCommand: v.testCommandSource, mergeMethod: v.mergeMethodSource,
      checks: file.value?.checks ? 'config' : 'default', worktreeRoot: fromEnv ? 'env' : 'default',
      hotFiles: file.value?.hotFiles ? 'config' : 'default', hideIdleAfterDays: file.value?.hideIdleAfterDays ? 'config' : 'default',
      staleWorktreeDays: file.value?.staleWorktreeDays ? 'config' : 'default', fullSuite: file.value?.fullSuite ? 'config' : 'default',
    },
  };
}

/**
 * The train's git timeout: `FLEET_GIT_TIMEOUT_MS` (per machine: the load is the machine's) > `.fleet.json` `gitTimeoutMs` >
 * `DEFAULT_GIT_TIMEOUT_MS`. A non-blank invalid env value is a ConfigError, never silently the default; a blank one reads as unset. `configValue` is a
 * thunk so a manifest-driven verb that must not load `.fleet.json` can pass `() => null`.
 * @returns {{ms: number, source: 'env'|'config'|'default'}}
 * @throws {ConfigError}
 */
export function resolveGitTimeoutMs({ env = process.env, configValue = () => null } = {}) {
  const raw = env.FLEET_GIT_TIMEOUT_MS;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim());
    if (!/^\d+$/.test(raw.trim()) || n < GIT_TIMEOUT_BOUNDS.min || n > GIT_TIMEOUT_BOUNDS.max) {
      throw new ConfigError([`FLEET_GIT_TIMEOUT_MS: must be a whole number of ms from ${GIT_TIMEOUT_BOUNDS.min} to ${GIT_TIMEOUT_BOUNDS.max} (got ${JSON.stringify(raw)})`]);
    }
    return { ms: n, source: 'env' };
  }
  const c = configValue();
  return c ? { ms: c, source: 'config' } : { ms: DEFAULT_GIT_TIMEOUT_MS, source: 'default' };
}
