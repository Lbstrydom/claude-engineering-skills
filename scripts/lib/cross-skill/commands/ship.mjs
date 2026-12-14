/**
 * @fileoverview Ship-domain registry commands (docs/plans/cross-skill-command-registry.md
 * — Cluster A template trio; grows in Phases 3–4).
 *
 * Behaviour-preserving moves of the legacy handlers: same envelope fields,
 * same refusal codes and exit codes, same ordering of store-touching
 * operations. Persistence goes through `ctx.deps` only.
 */
import { CommandError } from '../dispatch.mjs';
import { groupIntoWorkUnits, wantsWorkUnits } from '../work-unit-grouping.mjs';
import { findRepoRootFromCwd } from '../../assert-repo-root.mjs';
import { isPgTimestamptzText, UUID } from '../validators.mjs';

/**
 * The repo root every lock-related path check is anchored to. Resolved through
 * git (`findRepoRootFromCwd`), never `process.cwd()`: run from
 * `scripts/lib/audit/` the dangling-lock report read 269 against a true 3,
 * because every recorded `tests/…` path was being resolved under the
 * subdirectory (docs/plans/backlog-tooling-honesty.md §1 item 5). Realpath'd so
 * `classifyTestPath`'s containment check compares like with like.
 */
async function lockRepoRoot() {
  const { realpathSync } = await import('node:fs');
  return realpathSync(findRepoRootFromCwd());
}

/**
 * `record-ship-event` — /ship-checked writes its outcome. Moved from
 * `cmdRecordShipEvent`; the write template for every Cluster B migration:
 * validate → cloud degrade → lazy scope → port write → map the store's
 * discriminated result (`{ok:false}` becomes a thrown CommandError, never a
 * returned envelope — the unverified-write-success class F2 stays dead).
 */
export async function recordShipEventCmd(ctx) {
  const p = ctx.payload();
  if (!p.outcome) throw new CommandError('BAD_INPUT', 'outcome is required');
  if (!ctx.cloud.enabled) return ctx.degrade();
  const scope = await ctx.resolveScope();
  const repoId = scope.kind === 'scoped' ? scope.repoId : null;
  const res = await ctx.deps.recordShipEvent(repoId, {
    commitSha: p.commitSha || ctx.git.commitSha(),
    branch: p.branch || ctx.git.branch(),
    outcome: p.outcome,
    blockReasons: p.blockReasons,
    openP0Count: p.openP0Count,
    openP1Count: p.openP1Count,
    missingSpecCount: p.missingSpecCount,
    overriddenByUser: p.overriddenByUser,
    overrideFlag: p.overrideFlag,
    stackDetected: p.stackDetected,
    framework: p.framework,
    durationMs: p.durationMs,
  });
  if (!res.ok) {
    throw new CommandError('WRITE_FAILED',
      `ship event not persisted: ${res.reason ?? 'unknown'}${res.error ? ` (${res.error})` : ''}`,
      { reason: res.reason ?? null }, 1);
  }
  return { ok: true, cloud: true };
}

/**
 * Shared shape for the two /ship-nudge backlog readers.
 *
 * `measured:false` is NOT "zero obligations" — it is "nothing was measured".
 * Collapsing the two is exactly how a foreign 207 and a local 0 both looked
 * like ordinary numbers. Every unresolved path therefore returns the same
 * explicit shape rather than an empty-but-clean row set.
 */
function unmeasured(scope, reason, extra = {}) {
  return {
    ok: true,
    cloud: true,
    scope: { mode: scope?.kind === 'global' ? 'all-repos' : 'unresolved', repoId: null, slug: scope?.slug ?? null },
    measured: false,
    reason,
    rows: [], shown: 0, total: 0, byMode: { total: 0, code: 0, plan: 0 },
    ...extra,
  };
}

/** The store-scope argument for a resolved scope (D18 explicit-scope contract). */
const storeScopeFor = (scope) => (scope.kind === 'global' ? { allRepos: true } : { repoId: scope.repoId });

/** `--limit` / `--offset` for the capped nudge readers; the store clamps. */
const pageArgs = (ctx) => ({ limit: ctx.flag('limit'), offset: ctx.flag('offset') });

/**
 * Keyset cursor for the two nudge readers — the LAST row of a page, in that
 * reader's total order. Opaque to the caller (base64url JSON).
 *
 * Why not `--offset`: the /ship-checked workflow is "verify each row, then close it",
 * and every close removes a row from the view. An offset counts positions in a
 * set that has since shrunk, so `--offset 20` after closing k rows of page 1
 * silently skips k unread rows. A cursor names a POSITION IN THE ORDER, which a
 * removed row cannot move. Same reason `final-review-pending` pages by cursor.
 * Timestamps are the store's `::text` (microsecond-exact), never a JS Date.
 */
export function encodeNudgeCursor(kind, row) {
  const body = kind === 'unlocked'
    ? { v: 1, kind, fixedAt: row.fixed_at_cursor, findingId: row.audit_finding_id }
    : { v: 1, kind, severityRank: row.severity === 'HIGH' ? 0 : 1, acceptedAt: row.accepted_at_cursor, findingId: row.audit_finding_id };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/** Inverse of `encodeNudgeCursor`; anything else is BAD_INPUT, never a silent first page. */
export function decodeNudgeCursor(kind, raw) {
  let p;
  try {
    p = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
  } catch {
    throw new CommandError('BAD_INPUT', '--after is not a cursor this command issued (undecodable)');
  }
  // Value domains, not just types: every member is bound into the ordering
  // query, and the store answers a failed query with an empty page — so an
  // out-of-domain value would read as "no more rows", not as an error.
  const common = p && p.v === 1 && p.kind === kind && typeof p.findingId === 'string' && UUID.test(p.findingId);
  const ok = common && (kind === 'unlocked'
    ? typeof p.fixedAt === 'string' && isPgTimestamptzText(p.fixedAt)
    : (p.severityRank === 0 || p.severityRank === 1)
      && typeof p.acceptedAt === 'string' && isPgTimestamptzText(p.acceptedAt));
  if (!ok) throw new CommandError('BAD_INPUT', `--after is not a ${kind === 'unlocked' ? 'list-unlocked-fixes' : 'list-unremediated-acceptances'} cursor`);
  return kind === 'unlocked'
    ? { fixedAt: p.fixedAt, findingId: p.findingId }
    : { severityRank: p.severityRank, acceptedAt: p.acceptedAt, findingId: p.findingId };
}

/** `--after` for a nudge reader; refuses the ambiguous `--after` + `--offset`. */
function afterArg(ctx, kind) {
  const raw = ctx.flag('after');
  if (raw == null) return null;
  if (ctx.flag('offset') != null) {
    throw new CommandError('BAD_INPUT', '--after and --offset both say where a page starts — pass one (prefer --after)');
  }
  return decodeNudgeCursor(kind, raw);
}

/** The cursor for the page after `rows`, or null when this page was not full. */
const nextCursorFor = (kind, rows, limit) => (rows.length > 0 && rows.length >= limit
  ? encodeNudgeCursor(kind, rows[rows.length - 1]) : null);

/**
 * One page from a nudge reader, with a failed query surfaced as a failure.
 *
 * The readers' default is to swallow a query error and return `[]` — right for
 * a pre-push nudge, wrong here: an empty page ends a cursor walk
 * (`nextCursor: null`), so a transient store error mid-walk would read as "no
 * more rows" and the unread tail would silently never be examined. A thrown
 * CommandError carries `measured:false` and NO `nextCursor`, so a caller cannot
 * mistake it for exhaustion. The other reader callers (the /ship-checked nudge cards)
 * stay on the degrade path.
 */
async function readPageStrict(read) {
  try {
    return await read();
  } catch (err) {
    throw new CommandError('STORE_READ_FAILED',
      `could not read this page, so the list is NOT known to be complete: ${err.message}`,
      { measured: false, reason: 'store-read-failed' }, 1);
  }
}

/**
 * Locks whose cited `spec_path` no longer resolves — a hole in exactly the coverage this
 * nudge reports, and invisible from the view itself.
 *
 * Upstream report `b2c9a63f`. A lock REMOVES a finding from `unlocked_fixes` (that view's
 * only lock predicate is `EXISTS (SELECT 1 FROM regression_specs …)`), so a citation
 * naming a file nobody can open reads as coverage forever and nothing re-raises it.
 *
 * **Reported here rather than as a new command, deliberately.** This is the nudge an
 * operator already reads when asking "is my regression coverage real", and a separate CLI
 * would be a second surface to remember, document and sync. One fewer thing to keep alive
 * is the sustainable shape.
 *
 * **`count: null` means UNMEASURED, never zero.** Cloud off, an unresolved repo, or a
 * failed read all leave the question unasked, and an unasked question must not render as
 * a clean result — the house rule this repo keeps re-learning.
 *
 * Existence is resolved through `classifyTestPath`, the SAME oracle `lock-with-test`
 * refuses on (realpath + containment + regular-file), not a second spelling of it. So a
 * lock that would be refused today is exactly a lock reported dangling now.
 */
async function danglingLocksFor(ctx, repoId) {
  if (!repoId) return { count: null, reason: 'unresolved-repo', rows: [] };
  try {
    const recorded = await ctx.deps.getRecordedSpecPaths(repoId);
    const { classifyTestPath } = await import('../../path-validation.mjs');
    const repoRoot = await lockRepoRoot();
    const dangling = recorded.filter((r) => !classifyTestPath({ repoRoot, testPath: r.specPath }).ok);
    return {
      count: dangling.length,
      reason: null,
      checked: recorded.length,
      // Bounded like every other nudge payload: the count conveys scale, the rows are a
      // sample to act on.
      rows: dangling.slice(0, 5),
    };
  } catch (err) {
    return { count: null, reason: `unreadable: ${err.message}`, rows: [] };
  }
}

/**
 * `list-unlocked-fixes` — HIGH/P0 fixes with no regression spec.
 *
 * `rows` is ONE PAGE, so its length is NOT the obligation count — reporting it
 * as one undercounted 232 as "20" for weeks. `byMode.plan` is surfaced
 * separately because a plan finding can never carry a spec, and folding it in
 * makes an unactionable half of the backlog read as work. `agedOut` reports
 * what the 14-day window DROPPED, so "not shown" and "not owed" stay distinct
 * and an obligation cannot be discharged by waiting.
 */

export async function listUnlockedFixesCmd(ctx) {
  if (!ctx.cloud.enabled) {
    return {
      ok: true, cloud: false, scope: { mode: 'unresolved', repoId: null, slug: null },
      measured: false, reason: 'cloud-off', rows: [], shown: 0, total: 0, byMode: { total: 0, code: 0, plan: 0 },
      danglingLocks: { count: null, reason: 'cloud-off', rows: [] },
    };
  }
  const scope = await ctx.resolveScope();
  if (scope.kind === 'unresolved') return unmeasured(scope, scope.reason);

  const storeScope = storeScopeFor(scope);
  // `--all-ages` opts out of the 14-day window. The window stays the default:
  // an unbounded ship-time nudge becomes noise and earns `--no-verify`.
  const allAges = ctx.hasFlag('all-ages');
  const page = { ...pageArgs(ctx), allAges, after: afterArg(ctx, 'unlocked') };
  const rows = await readPageStrict(() => ctx.deps.getUnlockedFixes(storeScope, { ...page, strict: true }));
  const byMode = await ctx.deps.countUnlockedFixes(storeScope, { allAges });
  const aged = await ctx.deps.countAgedUnlockedFixes(storeScope);
  const danglingLocks = await danglingLocksFor(ctx, scope.repoId ?? null);
  const { limit, offset } = ctx.deps.resolveNudgePage(page);
  const base = {
    ok: true, cloud: true,
    scope: { mode: scope.kind === 'global' ? 'all-repos' : 'repo', repoId: scope.repoId ?? null, slug: scope.slug ?? null },
    measured: true, reason: null,
    rows, shown: rows.length, total: byMode.total, byMode,
    allAges,
    agedOut: aged.agedOut, agedOutByMode: aged.byMode,
    prePractice: aged.prePractice, practiceStart: aged.practiceStart,
    danglingLocks,
    // Echo the RESOLVED page, not the raw flags: the store clamps, so a caller
    // that asked for 10_000 and one that asked for nothing must be able to tell
    // what they actually received before concluding the tail is empty.
    limit, offset,
    nextCursor: nextCursorFor('unlocked', rows, limit),
  };

  // Same grouper as list-unremediated-acceptances; this reader's recency column
  // is `fixed_at` (the view's own name for it).
  const grouping = wantsWorkUnits(ctx);
  if (!grouping) return base;
  return { ...base, ...(await groupIntoWorkUnits(ctx, rows, { total: byMode.total, wantUnit: grouping.wantUnit, dateKey: 'fixed_at' })) };
}

/**
 * `list-unremediated-acceptances` — accepted findings never remediated.
 *
 * `notYetDue` (under the 7-day maturity floor) is reported beside `agedOut`
 * but is NOT a loss — those rows appear on their own once they mature.
 * Conflating them is the specific error this view invites, because both read
 * as "not shown". `acceptedPermanent` stays visible so the disposition cannot
 * become a silence button.
 */
export async function listUnremediatedAcceptancesCmd(ctx) {
  if (!ctx.cloud.enabled) {
    return {
      ok: true, cloud: false, scope: { mode: 'unresolved', repoId: null, slug: null },
      measured: false, reason: 'cloud-off', rows: [],
    };
  }
  const scope = await ctx.resolveScope();
  if (scope.kind === 'unresolved') return unmeasured(scope, scope.reason);

  const storeScope = storeScopeFor(scope);
  const allAges = ctx.hasFlag('all-ages');
  const page = { ...pageArgs(ctx), allAges, after: afterArg(ctx, 'unremediated') };
  const rows = await readPageStrict(() => ctx.deps.getUnremediatedAcceptances(storeScope, { ...page, strict: true }));
  const byMode = await ctx.deps.countUnremediatedAcceptances(storeScope, { allAges });
  const aged = await ctx.deps.countAgedUnremediatedAcceptances(storeScope);
  const acceptedPermanent = await ctx.deps.countAcceptedPermanent(storeScope);
  const { limit, offset } = ctx.deps.resolveNudgePage(page);
  const base = {
    ok: true, cloud: true,
    scope: { mode: scope.kind === 'global' ? 'all-repos' : 'repo', repoId: scope.repoId ?? null, slug: scope.slug ?? null },
    measured: true, reason: null,
    rows, shown: rows.length, total: byMode.total, byMode,
    byDisposition: { open: byMode.total, acceptedPermanent },
    allAges,
    agedOut: aged.agedOut, agedOutByMode: aged.byMode, agedOutBySeverity: aged.bySeverity,
    notYetDue: aged.notYetDue,
    prePractice: aged.prePractice, practiceStart: aged.practiceStart,
    limit, offset,
    nextCursor: nextCursorFor('unremediated', rows, limit),
  };

  const grouping = wantsWorkUnits(ctx);
  if (!grouping) return base;
  return { ...base, ...(await groupIntoWorkUnits(ctx, rows, { total: byMode.total, wantUnit: grouping.wantUnit, dateKey: 'accepted_at' })) };
}

/**
 * `recommend-skills` — the à-la-carte "what's worth running next" advisor.
 * Deterministic, nudge-not-gate, silent when nothing fits.
 */
export async function recommendSkillsCmd(ctx) {
  const { recommendSkills, renderRecommendationCard } = await import('../../skill-recommender.mjs');
  const { execSync } = await import('../../child-process.mjs');
  const { readFileSync } = await import('node:fs');
  const csv = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);

  const gitChangedFiles = () => {
    const run = (cmd) => {
      try {
        return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })
          .split('\n').map((s) => s.trim()).filter(Boolean);
      } catch { return []; }
    };
    return [...new Set([...run('git diff --name-only HEAD'), ...run('git ls-files --others --exclude-standard')])];
  };

  const changedFiles = ctx.flag('changed') ? csv(ctx.flag('changed')) : gitChangedFiles();
  // `PERSONA_TEST_APP_URL` unset is not the same fact as "no live target" — a
  // repo that only sets it for CI/PR-preview but runs a local dev server
  // otherwise has a runnable URL this env-only check would miss.
  const hasLiveUrl = Boolean(ctx.flag('url') || process.env.PERSONA_TEST_APP_URL);
  const justRan = ctx.flag('just-ran') || null;
  const maxFlag = ctx.flag('max');
  const max = Number.isFinite(Number(maxFlag)) && maxFlag ? Number(maxFlag) : 2;
  const planLenses = csv(ctx.flag('plan-lenses'));

  let auditFindings = [];
  const findingsFile = ctx.flag('findings');
  if (findingsFile) {
    try {
      const raw = JSON.parse(readFileSync(findingsFile, 'utf8'));
      auditFindings = Array.isArray(raw) ? raw
        : (Array.isArray(raw.findings) ? raw.findings
          : (Array.isArray(raw.allFindings) ? raw.allFindings : []));
    } catch (e) { process.stderr.write(`  [recommend] could not read --findings ${findingsFile}: ${e.message}\n`); }
  }

  // Idempotent ux-lock signal. Graceful when cloud is off (no signal, not an error).
  let unlockedHighFix = false;
  try {
    const ref = await ctx.deps.resolveRepoForStore({}).catch(() => null);
    if (ref?.repoRowId) {
      const rows = await ctx.deps.getUnlockedFixes({ repoId: ref.repoRowId });
      unlockedHighFix = Array.isArray(rows) && rows.length > 0;
    }
  } catch { /* cloud off / store error → no ux-lock signal, proceed */ }

  const recommendations = recommendSkills({ changedFiles, hasLiveUrl, auditFindings, planLenses, unlockedHighFix, justRan, max });
  const card = renderRecommendationCard(recommendations);
  if (ctx.flag('format') === 'human') { process.stdout.write(card); return undefined; }
  return { ok: true, hasLiveUrl, recommendations, card };
}

/**
 * `preview-gate` — resolve the /cycle Step 5 deploy-topology gate.
 *
 * The executable seam the cycle SKILL calls rather than re-deciding in prose.
 * `--format human` prints a one-line directive and emits no envelope, which is
 * why the handler returns undefined on that branch (the dispatcher's
 * documented "the text IS the output" contract).
 */
export async function previewGateCmd(ctx) {
  const { resolvePreviewGate } = await import('../../cycle/topology.mjs');
  const { cycleConfig } = await import('../../config.mjs');
  const gate = resolvePreviewGate(cycleConfig);
  if (ctx.flag('format') === 'human') {
    const tag = gate.action === 'halt' ? 'HALT' : gate.action === 'warn' ? 'WARN' : 'OK';
    process.stdout.write(gate.message ? `[${tag}] ${gate.message}\n` : '[OK] preview gate not_applicable — no action.\n');
    return undefined;
  }
  return { ok: true, ...gate };
}

/**
 * `lock-with-test` — record a unit/integration test as a finding's regression lock.
 *
 * REUSES `recordRegressionSpec` (a `unit-test` row has the identical shape).
 * What lives HERE and not in the store is the disk check: the store has no
 * business touching the filesystem, and "this test file exists" is a
 * CLI-boundary fact.
 *
 * The refusal is the point. A row saying "tests/foo.test.mjs locks finding X"
 * is a CLAIM, and closing 119 obligations by matching `primary_file` to a
 * same-named test would have moved the number while proving nothing.
 */
export async function lockWithTestCmd(ctx) {
  if (!ctx.cloud.enabled) return { ...ctx.degrade(), locked: false };
  if (ctx.hasFlag('worksheet')) return lockWithTestWorksheet(ctx);

  const findingId = ctx.flag('finding');
  const testPath = ctx.flag('test');
  const description = ctx.flag('description');
  // A whitespace-only `--description "   "` passed the old truthiness check
  // (audit 4a816c06): the string is non-empty, so `!description` is false,
  // but nothing readable is actually recorded — the same "mandatory" claim
  // the comment above makes, unenforced for one specific input shape.
  if (!findingId || !testPath || !description || !description.trim()) {
    // Concrete example, not `<angle-bracket>` syntax: PowerShell reserves `<`,
    // so a bracketed usage line is unpasteable on this repo's dev platform.
    return { ok: false, error: 'lock-with-test needs --finding, --test and --description. Example: '
      + 'node scripts/cross-skill.mjs lock-with-test --finding a4969127-d5d0-47bb-8b2e-0acb0ed71546 '
      + '--test tests/foo.test.mjs --description "pins the NUL-delimited parse path". '
      + 'The description is mandatory: an unexplained lock is an unverifiable claim. '
      + 'Run --worksheet for the reviewed queue.' };
  }

  const { classifyTestPath } = await import('../../path-validation.mjs');
  const repoRoot = await lockRepoRoot();
  // Delegate to the one canonical realpath+containment oracle: the previous
  // check never RESOLVED the target, so an in-repo symlink pointing outside was
  // accepted, and `existsSync` accepts a DIRECTORY, so a lock could name a
  // directory and read as evidence (INC-001 class).
  const verdict = classifyTestPath({ repoRoot, testPath });
  if (!verdict.ok) {
    const why = {
      'path-escapes-repo': `"${testPath}" resolves outside the repo`,
      'not-a-file': `"${testPath}" is not a regular file`,
      'test-file-not-found': `test file "${testPath}" does not exist — a lock naming a missing file is a fake check`,
      'path-unresolvable': `"${testPath}" could not be resolved (broken symlink or permission error)`,
      'sensitive-path': `"${testPath}" is a sensitive path`,
      'empty-path': 'a test path is required',
    }[verdict.reason] ?? verdict.reason;
    return { ok: false, error: `refusing: ${why}`, reason: verdict.reason };
  }

  // CROSS-TENANT WRITE FENCE. This used to scan an arbitrary 20 cross-repo rows
  // and adopt whatever repo_id the matched row carried — a legitimate finding
  // usually was NOT among those 20, and a foreign row's repo_id could be
  // written straight into a regression spec. Resolve identity FIRST, look the
  // finding up scoped to it, and take repo_id from the identity, never the row.
  const scope = await ctx.resolveScope();
  const repoId = scope.kind === 'scoped' ? scope.repoId : null;
  if (!repoId) {
    return { ok: false, error: 'refusing: repo identity unresolvable — a regression spec must be attributed to a repo, and guessing one is how another repo\'s findings got recorded.' };
  }
  const finding = await ctx.deps.findUnlockedFixInRepo({ repoId, findingId });
  if (!finding) {
    return { ok: false, error: `refusing: no unlocked finding "${findingId}" in THIS repo. If it exists elsewhere it belongs to another repository — locking it here would attribute the fix to the wrong repo.` };
  }

  const spec = await ctx.deps.recordRegressionSpec(repoId, {
    specPath: testPath,
    description,
    sourceKind: 'unit-test',
    sourceFindingId: findingId,
    sourceFindingType: 'audit',
    assertionCount: 0,
    domContractTypes: [],
  });
  // §2b F2. `locked` was `!!spec` — the same bare null that meant cloud-off,
  // five input refusals, and a DB outage. This command's whole job is to report
  // whether the finding IS locked, so an unverified write reporting
  // `locked:false` at exit 0 is the worst available answer: indistinguishable
  // from a refusal the operator can act on. It stays inside lock-with-test's
  // existing `{ok:false, error:'refusing: …'}` shape rather than throwing,
  // because this command reports refusals as data (its softFail declaration is
  // about the refusal paths, not about the write).
  if (!spec.ok) {
    return { ok: false, cloud: spec.cloud, locked: false, findingId, testPath, reason: spec.reason, error: `regression spec NOT written: ${spec.message}` };
  }
  return { ok: true, cloud: true, locked: true, specId: spec.specId, findingId, testPath };
}

/**
 * Operator worksheet for the unlocked-code backlog.
 *
 * The suggested test is a FILENAME HEURISTIC and is labelled as one: it does
 * NOT establish that the test covers the finding, which is why this emits a
 * queue for review instead of writing rows.
 */
async function lockWithTestWorksheet(ctx) {
  const { findTestFilesFor, classifyTestMatch } = await import('../../test-file-search.mjs');
  const { shellQuoteSingle, shellQuoteLabel } = await import('../../shell-quote.mjs');
  const scope = await ctx.resolveScope();

  // PER-COMMAND SCOPE CAPABILITY (plan D21). `--all-repos` is legitimate on the
  // read-only list-unlocked-fixes; it is NOT legitimate here, because every row
  // carries a pasteable lock command and lock-with-test refuses findings from
  // another repo. A global worksheet would be a queue of instructions that
  // cannot be followed. Refused BEFORE any store call.
  if (scope.kind === 'global') {
    return { ok: false, reason: 'all-repos-unsupported',
      error: '--all-repos is not supported by lock-with-test --worksheet: every row it emits is a '
        + 'per-repo lock command, and lock-with-test refuses findings from another repo. '
        + 'Scope it (--repo/--repo-id, or run inside the repo), or use list-unlocked-fixes --all-repos to browse.' };
  }
  if (scope.kind === 'unresolved') {
    return { ok: true, measured: false, reason: scope.reason, worksheet: '',
      note: 'repo scope unresolved — nothing was measured (this is NOT "no unlocked fixes").' };
  }

  // `mode` is applied in SQL, BEFORE the 20-row cap. Filtering in JS afterwards
  // took an arbitrary subset of an arbitrary subset.
  const storeScope = storeScopeFor(scope);
  const rows = await ctx.deps.getUnlockedFixes(storeScope, { mode: 'code' });
  // `allAges: false` spelled out rather than inherited — this line once read
  // `{ allAges }` against no such binding and threw on EVERY invocation of the
  // command /ship-checked Step 0.5b tells operators to run.
  const byMode = await ctx.deps.countUnlockedFixes(storeScope, { allAges: false });
  const capped = byMode.code > rows.length;

  const lines = ['# Unlocked code fixes — regression-lock worksheet', '',
    `${rows.length} shown of ${byMode.code} code obligations`
      + `${capped ? ' (page caps at 20 — re-run after locking these)' : ''}`
      + `${byMode.plan ? `; ${byMode.plan} plan finding(s) excluded — they can never carry a spec` : ''}.`,
    '',
    'The suggested test is a **filename heuristic only** — it does not prove the',
    'test covers this finding. Confirm by reading the test, then run its command.',
    'If no test covers it, write one; do NOT lock it to an unrelated file.',
    '',
    'One test file may lock SEVERAL findings — run every command below, including',
    'repeats of the same path.', ''];

  for (const r of rows) {
    const matches = findTestFilesFor(r.primary_file, findRepoRootFromCwd());
    const guess = matches[0] ?? null;
    // A rendered command is READ AS EVIDENCE that the lock is sound — that is
    // the whole reason it saves typing. So it is withheld when the only
    // candidate's directories contradict the source's.
    const verdict = guess ? classifyTestMatch(r.primary_file, guess) : null;
    const others = matches.length > 1 ? ` (+${matches.length - 1} other same-named match(es))` : '';
    lines.push(`## ${r.audit_finding_id}`);
    lines.push(`- file: \`${r.primary_file}\``);
    lines.push(`- category: ${r.category}`);
    if (!guess) {
      lines.push('- suggested test: **none found — write one**');
    } else if (verdict === 'unrelated') {
      lines.push(`- suggested test: **none confident**. Closest basename match is \`${guess}\`${others}, `
        + 'but it lives under a different module — a same-named file from elsewhere is not coverage. '
        + 'Read it, or write a test; then run `lock-with-test` with the path spelled out.');
    } else {
      lines.push(`- suggested test: \`${guess}\`${others} (exists — READ IT before locking)`);
      // Every interpolated value is shell-quoted: `guess` is discovered by
      // globbing and `category` is model-generated text, and the previous
      // rendering put the latter inside DOUBLE quotes with only `"` escaped —
      // which still expands `$(...)`, backticks and `$VAR`.
      lines.push('', '```bash',
        'node scripts/cross-skill.mjs lock-with-test'
        + ` --finding ${shellQuoteSingle(r.audit_finding_id)}`
        + ` --test ${shellQuoteSingle(guess)}`
        + ` --description ${shellQuoteLabel(`pins: ${r.category}`)}`,
        '```');
    }
    lines.push('');
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return undefined;
}


/**
 * `repoint-regression-spec` — move a lock to a different test, or remove it.
 *
 * **The gap this closes.** `list-unlocked-fixes` reports `danglingLocks` (added
 * for upstream b2c9a63f) — locks citing a file that is no longer there — and
 * nothing could act on the report. `lock-with-test` refuses an already-locked
 * finding, correctly; `record-regression-spec` cannot re-point a `unit-test`
 * row either, because its arbiter includes `spec_path`, so a call naming a new
 * path inserts a SECOND row and leaves the stale citation standing. Reported by
 * a consumer 2026-09-07 (upstream 429683ac) with two measured dangling rows —
 * one whose test was deleted in the same PR that recorded the lock, one
 * recorded sixteen days after its test was deleted, i.e. false when written.
 *
 * **`--delete` is not a convenience.** Where no test discharges the finding,
 * removing the row is the honest outcome: the finding returns to
 * `unlocked_fixes` and gets raised again. Re-pointing it at a loosely-related
 * file would make the dangling count go down while the claim stays false —
 * exactly the "closing 119 obligations by matching primary_file" move
 * `lock-with-test`'s own docstring refuses.
 *
 * **The refusals mirror `lock-with-test`'s, because they guard the same claim.**
 * The new path goes through `classifyTestPath` — the one realpath+containment
 * oracle — so a re-point cannot land somewhere `lock-with-test` would have
 * refused. Identity is resolved FIRST and the repo id comes from the identity,
 * never from a row.
 *
 * **An ambiguous (repo, finding) is named and refused, never guessed.** That
 * pair is not unique by construction: the unit-test arbiter is
 * (repo_id, spec_path, source_finding_id), so a finding can legitimately carry
 * two rows. Picking the newest would silently repair one citation and leave the
 * other — which is how the second dangling row in the report came to exist.
 */
/**
 * `close-finding` — discharge ONE finding by row id: `--as fixed` (with
 * `--commit`), `--as dismissed`, or `--as accepted-permanent` (both with a
 * mandatory `--reason`).
 *
 * The closing command `/ship-checked` Step 0.5e printed, `final-review-record-fix`, is
 * scoped to final-review passes, so it could not close any ordinary-pass
 * finding — every row of the 2026-10-02 queue. By id, not run+fingerprint:
 * the ids are what both nudge readers print, and an id cannot match a second
 * row in another bucket or pass.
 */
export async function closeFindingCmd(ctx) {
  if (!ctx.cloud.enabled) return { ...ctx.degrade(), closed: false };
  const findingId = ctx.flag('finding');
  const disposition = ctx.flag('as');
  const reason = ctx.flag('reason') ?? '';
  const commitSha = ctx.flag('commit') ?? null;
  const reasonClass = ctx.flag('reason-class') ?? null;
  if (!findingId || !ctx.deps.FINDING_DISPOSITIONS.includes(disposition)) {
    return { ok: false, closed: false, error: 'close-finding needs --finding and --as fixed|dismissed|accepted-permanent. Example: '
      + 'node scripts/cross-skill.mjs close-finding --finding a4969127-d5d0-47bb-8b2e-0acb0ed71546 --as fixed --commit 41c4d194' };
  }
  if (disposition === 'fixed' && !commitSha) {
    return { ok: false, closed: false, error: 'refusing: --as fixed needs --commit, the commit that fixed it — a fix with no commit cannot be checked.' };
  }
  const scope = await ctx.resolveScope();
  const repoId = scope.kind === 'scoped' ? scope.repoId : null;
  if (!repoId) {
    return { ok: false, closed: false, error: 'refusing: repo identity unresolvable — a finding is closed within its own repo, never by an unscoped id.' };
  }
  const res = await ctx.deps.closeFindingById({ repoId, findingId, disposition, reason, commitSha, reasonClass });
  if (!res.ok) {
    const why = {
      'reason-required': `--as ${disposition} needs a non-empty --reason: a dismissal or permanent acceptance is a claim, and an unexplained one cannot be checked`,
      'not-found-in-repo': `no finding "${findingId}" in THIS repo`,
      'reason-class-required': `--as ${disposition} needs --reason-class, one of the closed vocabulary (false-positive|not-actionable|duplicate|out-of-scope|accepted-risk|already-fixed|control-marker|other): the free-text --reason cannot be counted`,
    }[res.reason] ?? `${res.reason}${res.detail ? ` (${res.detail})` : ''}`;
    return { ok: false, closed: false, error: `refusing: ${why}`, reason: res.reason };
  }
  return { ok: true, closed: true, ...res };
}

export async function repointRegressionSpecCmd(ctx) {
  if (!ctx.cloud.enabled) return { ...ctx.degrade(), repointed: false, deleted: false };

  const findingId = ctx.flag('finding');
  const wantsDelete = ctx.hasFlag('delete');
  const specPath = ctx.flag('test');
  const description = ctx.flag('description');

  if (!findingId) {
    return { ok: false, error: 'repoint-regression-spec needs --finding. Example: '
      + 'node scripts/cross-skill.mjs repoint-regression-spec --finding a4969127-d5d0-47bb-8b2e-0acb0ed71546 '
      + '--test tests/foo.test.mjs --description "the old spec was deleted when the constant became generated". '
      + 'Use --delete instead of --test when no test discharges the finding.' };
  }
  if (wantsDelete && (specPath || description)) {
    // Two intents in one call: which one wins is not something to infer.
    return { ok: false, error: 'refusing: --delete takes neither --test nor --description. '
      + 'Removing a lock and re-pointing one are different outcomes for the finding — '
      + 'a deleted lock returns it to unlocked_fixes, a re-pointed one does not.' };
  }
  if (!wantsDelete && (!specPath || !description || !description.trim())) {
    return { ok: false, error: 'repoint-regression-spec needs --test and --description (or --delete). '
      + 'The description is mandatory: an unexplained re-point is an unverifiable claim, '
      + 'the same reason lock-with-test requires one.' };
  }

  // Resolve identity BEFORE reading any row, and take repo_id from the identity
  // — the cross-tenant fence lock-with-test grew after it adopted a foreign
  // row's repo_id.
  const scope = await ctx.resolveScope();
  const repoId = scope.kind === 'scoped' ? scope.repoId : null;
  if (!repoId) {
    return { ok: false, error: 'refusing: repo identity unresolvable — a regression spec belongs to a repo, and guessing one is how another repo\'s findings got recorded.' };
  }

  if (!wantsDelete) {
    const { classifyTestPath } = await import('../../path-validation.mjs');
    const verdict = classifyTestPath({ repoRoot: await lockRepoRoot(), testPath: specPath });
    if (!verdict.ok) {
      // Same vocabulary as lock-with-test: a re-point that lands on a missing
      // file has replaced one dangling citation with another.
      const why = {
        'path-escapes-repo': `"${specPath}" resolves outside the repo`,
        'not-a-file': `"${specPath}" is not a regular file`,
        'test-file-not-found': `test file "${specPath}" does not exist — re-pointing at a missing file just moves the dangling lock`,
        'path-unresolvable': `"${specPath}" could not be resolved (broken symlink or permission error)`,
        'sensitive-path': `"${specPath}" is a sensitive path`,
        'empty-path': 'a test path is required',
      }[verdict.reason] ?? verdict.reason;
      return { ok: false, error: `refusing: ${why}`, reason: verdict.reason };
    }
  }

  const found = await ctx.deps.getRegressionSpecsForFinding(repoId, findingId);
  if (!found.ok) {
    // A read that did not happen must not be reported as "no lock" — that would
    // read as "nothing to fix" over a store outage.
    return { ok: false, error: `refusing: could not read this finding's locks (${found.reason}): ${found.message}`, reason: found.reason };
  }
  if (found.rows.length === 0) {
    return { ok: false, error: `refusing: no regression spec in THIS repo for finding "${findingId}". `
      + 'If the finding is unlocked, lock-with-test is the verb; if it belongs to another repo, it is not yours to re-point.',
    reason: 'no-such-lock' };
  }
  if (found.rows.length > 1) {
    return { ok: false,
      error: `refusing: finding "${findingId}" carries ${found.rows.length} regression specs in this repo, so "the" lock is ambiguous. `
        + 'Candidates: ' + found.rows.map((r) => `${r.id} -> ${r.specPath}`).join('; ')
        + '. Act on them one at a time (this is legal: the unit-test arbiter is (repo, path, finding), so one finding may carry several citations).',
      reason: 'ambiguous-lock',
      candidates: found.rows };
  }

  const target = found.rows[0];
  if (wantsDelete) {
    const res = await ctx.deps.deleteRegressionSpec(repoId, target.id);
    if (!res.ok) return { ok: false, error: `delete failed (${res.reason}): ${res.message}`, reason: res.reason };
    return { ok: true, cloud: true, deleted: true, repointed: false, specId: res.specId, previousPath: res.specPath, findingId,
      note: 'the finding returns to unlocked_fixes — it is an open obligation again, which is the point' };
  }

  const res = await ctx.deps.repointRegressionSpec(repoId, { specId: target.id, specPath, description });
  if (!res.ok) return { ok: false, error: `re-point failed (${res.reason}): ${res.message}`, reason: res.reason };
  return { ok: true, cloud: true, repointed: true, deleted: false, specId: res.specId, previousPath: target.specPath, specPath: res.specPath, findingId };
}

/**
 * `record-regression-spec` — /ux-lock writes a new Playwright spec.
 *
 * Moved from `cmdRecordRegressionSpec`. The `!repoId` refusal is load-bearing
 * and stays a hard error: the (repo_id, spec_path) arbiter is a FULL index and
 * a NULL repo_id is distinct from every other NULL in Postgres, so an unscoped
 * row INSERTs a duplicate on every re-run instead of updating.
 *
 * A `sourceKind` of `unit-test` is path-checked; every other kind is not. See the
 * comment on the branch below — that asymmetry is the decision, not an oversight.
 */
export async function recordRegressionSpecCmd(ctx) {
  const p = ctx.payload();
  if (!p.sourceKind || !p.description) {
    throw new CommandError('BAD_INPUT', 'sourceKind and description are required');
  }
  if (!p.specPath) throw new CommandError('BAD_INPUT', 'specPath is required');
  if (!ctx.cloud.enabled) return { ...ctx.degrade(), specId: null };
  // A SCOPED existence check: `unit-test` rows are validated, every other kind is not.
  // This NARROWS an earlier reversal recorded here rather than undoing it, and the
  // reasoning is the useful part.
  //
  // The reverted attempt was an UNCONDITIONAL probe. It broke two contracts — the
  // golden-envelope capture (placed above the cloud-off return, so a supported degrade
  // became a refusal) and the write-outcome fixture (a synthetic `tests/x.spec.ts`
  // asserting exit codes, not paths) — and repairing those guards to fit it would have
  // been fitting the tests to the change, so it was backed out whole. That refusal was
  // right. But both breakages were collateral from the SCOPE, not evidence against the
  // check: the capture writes `sourceKind: "audit-loop-fix"` and the fixture `'ux-lock'`,
  // so neither is a unit-test row and neither reaches the branch below.
  //
  // WHY unit-test, and only unit-test (upstream 429683ac, measured 2026-09-07).
  // `source_kind: 'unit-test'` is not a label: it selects a different upsert arbiter
  // ((repo_id, spec_path, source_finding_id) instead of (repo_id, spec_path)) and it
  // excludes the row from ux-lock's adoption census. It is `lock-with-test`'s row shape,
  // and that verb EARNS it by resolving the path through `classifyTestPath`. This verb
  // took `sourceKind` straight from the payload under no constraint, so
  // `record-regression-spec --json '{"sourceKind":"unit-test",…}'` minted a row
  // indistinguishable in the store from a validated one — the validating verb's whole
  // guarantee was bypassable through its sibling. Measured in the consumer's store
  // 2026-09-07: the lock on finding e473285b (spec row 806ce553, created 2026-08-29
  // 19:11Z) cited `tests/unit/contracts/noV1RegistryInValidators.test.js`, which had been
  // deleted 16 days earlier on 2026-08-13 by 2e25afda — false on arrival, not invalidated
  // later by a refactor. The attribution is checkable rather than assumed: `lock-with-test`
  // already carried `classifyTestPath` at that date (rev 0088db7c), so it cannot have
  // written a lock citing an already-deleted file, and `ux-lock-run.mjs` cannot write a
  // unit-test row at all — it passes no `sourceFindingId`, which the store requires for
  // that kind. This verb was the only remaining route.
  //
  // That measurement retired this comment's previous claim, which said a write-time probe
  // "catches none of the real population" on upstream b2c9a63f's 3 of 3 dangling citations
  // that were true when written. 429683ac added two more rows from the same consumer and
  // a probe would have stopped one. The known population is 1 of 5, not 0 of 3.
  //
  // The other half of the original reasoning survives intact, which is why the branch is
  // conditional: /ux-lock, plan-verify and manual runs legitimately record the intent
  // BEFORE the spec file is saved, so for them a missing path is not yet a defect — and
  // the read-side `danglingLocks` report surfaces a genuine typo one ship later.
  //
  // Considered and deliberately NOT done, so the next reader need not re-derive them:
  //   - Refusing `unit-test` here outright, so the two verbs stop being interchangeable.
  //     Stronger, but it withdraws a capability whose only measured abuse is the missing
  //     probe, and this bundle syncs to consumers whose callers cannot be observed from
  //     here. Honouring the contract is the smallest change that is a true function of
  //     the defect; withdrawing the verb is a scope decision needing its own evidence.
  //   - Importing lock-with-test's `findUnlockedFixInRepo` check as well. It would be
  //     WRONG here: that check refuses an ALREADY-LOCKED finding, which is precisely the
  //     row this verb's unit-test arbiter exists to UPDATE.
  //   - Storing the citation's write-time truth (a probed-at column) so the read side
  //     could separate "false on arrival" from "invalidated later by a refactor". With
  //     the branch below in place a dangling unit-test row is true-when-written by
  //     construction, and for the deferred-write kinds the flag would record false on
  //     every legitimate call. Near-constant where it is cheap, redundant where it would
  //     have meant something.
  if (p.sourceKind === 'unit-test') {
    const { classifyTestPath } = await import('../../path-validation.mjs');
    // The SAME oracle lock-with-test refuses on and the danglingLocks report measures
    // with — a second spelling would let a row be writable and dangling at once.
    const verdict = classifyTestPath({ repoRoot: await lockRepoRoot(), testPath: p.specPath });
    if (!verdict.ok) {
      const why = {
        'path-escapes-repo': `"${p.specPath}" resolves outside the repo`,
        'not-a-file': `"${p.specPath}" is not a regular file`,
        'test-file-not-found': `test file "${p.specPath}" does not exist — a unit-test lock naming a missing file reads as coverage forever`,
        'path-unresolvable': `"${p.specPath}" could not be resolved (broken symlink or permission error)`,
        'sensitive-path': `"${p.specPath}" is a sensitive path`,
        'empty-path': 'a test path is required',
      }[verdict.reason] ?? verdict.reason;
      throw new CommandError('BAD_INPUT',
        `refusing: ${why}. sourceKind "unit-test" claims lock-with-test's row shape, so it `
        + 'must clear the same path contract. If the spec is written AFTER this call, use a '
        + 'deferred-write kind (ux-lock, plan-verify, manual), which is not probed.',
        { reason: verdict.reason }, 2);
    }
  }
  const scope = await ctx.resolveScope();
  const repoId = scope.kind === 'scoped' ? scope.repoId : null;
  if (!repoId) {
    throw new CommandError('BAD_INPUT',
      'regression specs require a resolved repoId — run resolve-repo-identity --persist first');
  }
  const res = await ctx.deps.recordRegressionSpec(repoId, {
    specPath: p.specPath ?? null,
    description: p.description,
    commitSha: p.commitSha || ctx.git.commitSha(),
    assertionCount: p.assertionCount,
    domContractTypes: p.domContractTypes,
    sourceKind: p.sourceKind,
    sourceFindingId: p.sourceFindingId,
    sourceFindingType: p.sourceFindingType,
  });
  // §2b F2: the writer reports its own outcome, so `ok: !!specId` is no longer
  // writable. `/ux-lock` reads `.specId` on success, which is unchanged; what
  // changes is that a REFUSED or FAILED write is now exit 1 with a reason
  // instead of `{ok:false}` at exit 0.
  if (!res.ok) {
    // Exit 1 for a write that FAILED, 2 for one the store REFUSED on its input.
    // The repo's convention is "you asked wrong" (2) vs "we tried and it did not
    // work" (1), and collapsing them would put a DB outage in the same bucket as
    // a typo — which is the distinction this whole conversion exists to restore.
    const failed = res.reason === 'write-failed';
    throw new CommandError(failed ? 'WRITE_FAILED' : 'BAD_INPUT',
      `recordRegressionSpec: ${res.message}`, { reason: res.reason }, failed ? 1 : 2);
  }
  return { ok: true, cloud: true, specId: res.specId };
}

/**
 * `record-regression-spec-run` — append a pass/fail run to a spec.
 *
 * Moved from `cmdRecordRegressionSpecRun`. The store reports its own outcome
 * (fixed 2026-08-12): this emitted an unconditional `{ok:true}` while the
 * writer swallowed every error, so a run that never reached the store reported
 * as persisted.
 *
 * NOTE (Cluster F): `specId` is an opaque parent id with no ownership check —
 * the deferred `parent: {table:'regression_specs'}` declaration lands here.
 */
export async function recordRegressionSpecRunCmd(ctx) {
  const p = ctx.payload();
  if (!p.specId || typeof p.passed !== 'boolean') {
    throw new CommandError('BAD_INPUT', 'specId and passed (bool) are required');
  }
  if (!ctx.cloud.enabled) return ctx.degrade();
  // D7 / Phase 8: thread the RESOLVED repo into the writer's parent join.
  // `null` for unresolved/none scope relaxes the TENANT predicate only —
  // the parent-existence join always applies, so a dangling id is refused
  // either way. The registry's `parent:` declaration is for conformance;
  // the SQL is the enforcement.
  const scope = await ctx.resolveScope();
  const repoId = scope.kind === 'scoped' ? scope.repoId : null;
  const res = await ctx.deps.recordRegressionSpecRun(p.specId, {
    passed: p.passed,
    commitSha: p.commitSha || ctx.git.commitSha(),
    capturedRegression: p.capturedRegression,
    durationMs: p.durationMs,
    errorMessage: p.errorMessage,
    runContext: p.runContext,
  }, { repoId });
  if (!res.ok) {
    throw new CommandError('WRITE_FAILED',
      `regression spec run not persisted: ${res.reason ?? 'unknown'}${res.error ? ` (${res.error})` : ''}`,
      { reason: res.reason ?? null }, 1);
  }
  return { ok: true, cloud: true };
}
