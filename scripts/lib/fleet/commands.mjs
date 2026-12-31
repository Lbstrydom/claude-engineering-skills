/**
 * @fileoverview The registry verbs of /fleet: status, add, claim, ready, touch,
 * hold, start, repair. Each returns plain data `{ok, code, text, ...}`; the CLI
 * (`scripts/fleet.mjs`) only dispatches and prints.
 *
 * Shape of every mutating verb (plan §2, "Every registry mutation is a
 * transaction"): gather slow git/gh facts OUTSIDE the lock → `transact` (takes
 * `fleet/.lock`, re-reads, evaluates the gate on the fresh read, writes) →
 * release. `status` takes no lock and writes nothing to the REGISTRY; it never renews a lease. It does refresh its derived
 * caches beside the registry (unregistered work, prune, upstream count, session-log records).
 *
 * Result `code`: `ok` (exit 0) · `refused` (3) · `unmeasured` (5) · `error` (1) · `argv` (2).
 *
 * @module scripts/lib/fleet/commands
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArgvError } from '../cli-io.mjs';
import { missingToolingWarning } from './bundle-stamp.mjs';
import {
  runGit, headOf, listWorktrees, tipSubject, repoToplevel, changedFiles,
} from './git-facts.mjs';
import { samePath as samePathOnPlatform } from '../harness-paths.mjs';
import { listPullRequests, materializePrRef, prSourceIdentity } from './gh-facts.mjs';
import {
  broadClaimPatterns, claimMode, decideClaim, idleMsFrom, isBlockingConflict, isTerminalState, splitHidden, validateClaimPatterns,
} from './overlap.mjs';
import { eolFlipLines, eolFlips, eolJson } from './eol-flips.mjs';
import { sharedSurfaceLine, sharedSurfaceTouched, testsLoadingAt } from './shared-surface.mjs';
import { renderCommand } from './shell-quote.mjs';
import { renderClaimVerdict, renderStatus, renderUnregistered } from './render.mjs';
import {
  UNREGISTERED_BUDGET, cacheRecord, coveredBy, groupUnregistered, liveSessionsOf, scanArchiveTags, unregisteredCacheDir, unregisteredWork,
  writeUnregisteredCache,
} from './unregistered.mjs';
import { renderChipPrompt, renderOpenTrains } from './render-train.mjs';
import { WaitingOnSchema, listTrains, probesDir, quarantine, transact } from './registry.mjs';
import { cancelFailedLine, cancelRepoWorkGone } from './lease-workgone.mjs';
import { readySet, testedTogether, testedTogetherLine } from './tested-together.mjs';
import { stackBaseFor, writeStackBase } from './stack-bases.mjs';
import { stackAncestry } from './stack-ancestry.mjs';
import { FULL_SUITE_LOG_LINE, fullSuiteOf, landingOf, landingRollupLine } from './config.mjs';
import {
  buildStatusFrom, gatherFacts, leaseMsFrom, othersFor, withMergedEvidence, readyChecks, resolveUpstream, statusChecks,
} from './facts.mjs';
import { parseWaitingOn, splitPaths } from './argv.mjs';
import { parsePorcelainZ } from './worktree-status.mjs';
import { newDirectiveId, readDirectives, readHosts, writeDirective, writeHost } from './directives.mjs';
import { planPrune } from './prune.mjs';
import { listRuns, resolveRunsDir, summariseRuns } from '../run-heartbeat.mjs';
import { PRUNE_STATUS_BUDGET_MS, invalidatePruneCache, pruneStatusLine, summarisePrune, writePruneCache } from './prune-summary.mjs';
import { proposalsLine, readProposalsSummary } from './proposals.mjs';
import { refreshUpstreamCache, renderUpstreamLine } from './upstream-count.mjs';
import { refreshRecordCache, renderRecordLine } from './record-count.mjs';
import { ok, refused, failed } from './result.mjs';


/**
 * The repo's tracked files, for telling a concrete claim overlap from an abstract one
 * (overlap.mjs isAbstractPair). `null` when git cannot answer: callers then treat every
 * intersecting pair as concrete (fail closed), never as abstract.
 * @param {string} cwd @returns {string[]|null}
 */
function trackedFilesOf(cwd) {
  // --full-name + the ':/' pathspec: the WHOLE repo, as repo-root-relative paths, from any subdirectory
  // (claim patterns are repo-relative; a subtree listing made the abstract check wrong there — audit R2-H1).
  const r = runGit(['ls-files', '-z', '--full-name', '--', ':/'], cwd, { timeoutMs: 30_000 });
  return r.ok ? r.stdout.split('\0').filter(Boolean) : null;
}

export { ok, refused, failed };
export const lockFailed = () => failed('could not acquire fleet/.lock (contention) — nothing was changed; retry');

/**
 * What HEAD is, with a detached HEAD and a FAILED `git` call kept apart: a branch
 * name, `{detached:true}` (git answered: no branch), or `{ok:false, reason}` (git did
 * not answer, so nothing is known about HEAD).
 * @returns {{ok: true, branch: string|null, detached: boolean} | {ok: false, reason: string}}
 */
export function headState(cwd) {
  const r = runGit(['branch', '--show-current'], cwd);
  if (!r.ok) return { ok: false, reason: r.reason ?? 'git branch failed' };
  const branch = r.stdout.trim();
  return branch ? { ok: true, branch, detached: false } : { ok: true, branch: null, detached: true };
}

/** Current branch name, or null when detached OR when git failed — use `headState` where the two differ. */
export function currentBranch(cwd) {
  const h = headState(cwd);
  return h.ok ? h.branch : null;
}

/** `git` could not answer a question the command needs (exit 1, unlike a bad argument, exit 2). */
export class GitUnavailableError extends Error {
  constructor(message) { super(message); this.name = 'GitUnavailableError'; }
}

/** The participant identity: `--id`, else the current branch. */
export function selfId(ctx, flags) {
  if (flags['--id'] !== undefined) return flags['--id'];
  const h = headState(ctx.cwd);
  // A failed `git` call is an operational error, not "you are on a detached HEAD" (which `--id` cures).
  if (!h.ok) throw new GitUnavailableError(`could not determine the current branch (${h.reason}); pass --id <name> to proceed without it`);
  if (!h.branch) throw new ArgvError('fleet: HEAD is detached — pass --id <name>');
  return h.branch;
}

export const leaseIso = (ctx) => new Date(ctx.now.getTime() + leaseMsFrom(ctx.env)).toISOString();
export const nowIso = (ctx) => ctx.now.toISOString();

/** Validate `--waiting-on` / `--clear-waiting` (and, for touch, `--unwait`) into `{clear, adds, removes}`. */
function waitingFromFlags(flags, ctx) {
  const adds = (flags['--waiting-on'] ?? []).map((spec) => {
    const { kind, ref, note } = parseWaitingOn(spec);
    const r = WaitingOnSchema.safeParse({ kind, ref, ...(note !== null ? { note } : {}), since: nowIso(ctx) });
    if (!r.success) throw new ArgvError(`--waiting-on ${JSON.stringify(spec)}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}`);
    return r.data;
  });
  // --unwait kind:ref (D10): a wait is identified by kind and ref alone, so a note is a usage error, and so is combining it with --clear-waiting.
  const removes = (flags['--unwait'] ?? []).map((spec) => {
    const { kind, ref, note } = parseWaitingOn(spec);
    if (note !== null) throw new ArgvError(`--unwait ${JSON.stringify(spec)}: a wait is identified by kind:ref - leave the note out`);
    const r = WaitingOnSchema.safeParse({ kind, ref, since: nowIso(ctx) });
    if (!r.success) throw new ArgvError(`--unwait ${JSON.stringify(spec)}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}`);
    return { kind, ref };
  });
  if (removes.length && flags['--clear-waiting']) throw new ArgvError('--unwait cannot be combined with --clear-waiting (the first drops named waits, the second drops all of them)');
  return { clear: Boolean(flags['--clear-waiting']), adds, removes };
}

/**
 * The new waiting list. A wait that is re-added keeps the AGE (`since`) it already had, whether or not `--clear-waiting` emptied
 * the list first: clearing one wait must not reset the age of the others it re-adds (p-35d6). Only a wait that did not exist yet
 * starts now. The note and everything else come from the re-add.
 */
function applyWaiting(existing, w) {
  let list = w.clear ? [] : [...existing];
  for (const r of w.removes ?? []) list = list.filter((x) => !(x.kind === r.kind && x.ref === r.ref));
  for (const a of w.adds) {
    const prior = existing.find((x) => x.kind === a.kind && x.ref === a.ref);
    list = list.filter((x) => !(x.kind === a.kind && x.ref === a.ref));
    list.push(prior ? { ...a, since: prior.since } : a);
  }
  return list;
}

/**
 * The commit a session began from: the merge-base of the MEASURED base (the fresher
 * of the local base and its upstream - `facts.base.measure`) and the session's head.
 * A baseline that cannot be established is REPORTED, never substituted (a branch
 * HEAD is not a start point).
 * @param {{cwd: string, config: {baseBranch: string}}} ctx
 * @param {string|null} branch
 * @param {ReturnType<typeof import('./git-facts.mjs').resolveMeasurementBase>} measure
 * @param {{git?: typeof runGit}} [opts] - injectable for tests
 * @returns {{ok: true, oid: string} | {ok: false, kind: 'base-unresolvable'|'no-merge-base'|'git-error', reason: string}}
 */
export function startOidFor(ctx, branch, measure, { git = runGit } = {}) {
  if (!measure?.ok) return { ok: false, kind: measure?.kind ?? 'base-unresolvable', reason: measure?.reason ?? `base branch ${ctx.config.baseBranch} was not measured` };
  const headRef = branch ? `refs/heads/${branch}` : 'HEAD';
  const head = git(['rev-parse', '--verify', '--quiet', `${headRef}^{commit}`], ctx.cwd);
  if (!head.ok) return { ok: false, kind: 'git-error', reason: `cannot resolve ${headRef}: ${head.reason ?? 'not found'}` };
  const mb = git(['merge-base', measure.oid, head.stdout.trim()], ctx.cwd);
  if (mb.ok) return { ok: true, oid: mb.stdout.trim() };
  if (mb.status === 1) return { ok: false, kind: 'no-merge-base', reason: `${headRef} and ${measure.ref} have no common ancestor (unrelated histories)` };
  return { ok: false, kind: 'git-error', reason: `git merge-base failed: ${mb.reason}` };
}

// ── status ──────────────────────────────────────────────────────────────────

/**
 * The prune count for `status` (upstream 56773c7c): `planPrune` over the facts status already gathered (no second
 * gh round trip), under a budget, summarised into one line and the derived cache `next` reads. Never throws: a plan
 * that could not be made REPLACES the cached count with an unmeasured record (the previous count is no longer known
 * to hold), never a zero; a cache that cannot be written is a warning.
 */
export function statusPrune(ctx, facts, observedAt, { plan = planPrune, write = writePruneCache, dir = unregisteredCacheDir(ctx.cwd) } = {}) {
  let record; let w;
  try {
    record = summarisePrune(plan(ctx, { facts, deadlineAt: Date.now() + PRUNE_STATUS_BUDGET_MS }), observedAt);
    w = write(dir, record);
  } catch (e) {
    const reason = `the prune plan could not be made: ${e.message}`;
    w = invalidatePruneCache(dir, reason, observedAt);
    record = { complete: false, reason };
  }
  return { record, line: pruneStatusLine(record, ctx.cmd, ctx.config?.pruneAlert ?? null), warning: w.ok ? null : `prune-count cache not written (${w.reason})` };
}

/**
 * The prune record as `status --json` shows it: without `at`, which is this status's own `observedAt` under another
 * name. A second clock in the payload would make two runs over the same repo differ by more than `observedAt`.
 */
const statusPruneView = ({ at: _at, ...rest }) => rest;

/** `fleet status` — strictly read-only: no lock, no registry write, no lease renewal. */
export function cmdStatus(ctx, flags = {}) {
  const fetched = flags['--fetch'] ? fetchBase(ctx) : null;
  const facts = gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, cmd: ctx.cmd });
  let status = buildStatusFrom(facts);
  const hook = statusChecks({ cwd: ctx.cwd, config: ctx.config, status });
  if (hook.findings.length) { facts.findings = [...(facts.findings ?? []), ...hook.findings]; status = buildStatusFrom(facts); }
  const warnings = [];
  if (fetched && !fetched.ok) warnings.push(`--fetch failed (${fetched.reason}); measured against the last fetch`);
  if (facts.hold?.invalid) warnings.push(`hold.json unreadable (${facts.hold.invalid})`);
  for (const t of facts.trainsInvalid) warnings.push(`train record unreadable: ${t.file} (${t.reason})`);
  const general = hook.findings.filter((f) => !f.sessions?.length);
  // The ONE place the default view hides stale untracked items; `status` itself stays complete.
  const view = splitHidden(status, { all: Boolean(flags['--all']), idleMs: idleMsFrom(ctx.config) });
  const hosts = readHosts(ctx.dir);
  const directives = readDirectives(ctx.dir);
  // Unregistered work (plan §2.2): its own section, independent of the idle hide, and the derived cache the
  // checkpoint footer reads. Only status scans; the footer never does.
  const { live, mergedUnreleased } = liveSessionsOf(facts, status);
  const deadlineAt = Date.now() + UNREGISTERED_BUDGET.statusMs;
  const unregistered = unregisteredWork(ctx.cwd, ctx, coveredBy([...live, ...mergedUnreleased]), { facts, deadlineAt });
  const archiveTags = scanArchiveTags(ctx.cwd, { baseRev: facts.baseOid, deadlineAt });
  if (unregistered.queried) {
    const w = writeUnregisteredCache(unregisteredCacheDir(ctx.cwd), cacheRecord(unregistered, ctx.now));
    if (!w.ok) warnings.push(`unregistered-work cache not written (${w.reason})`);
  }
  const prune = statusPrune(ctx, facts, status.observedAt ?? new Date(ctx.now ?? Date.now()).toISOString());
  if (prune.warning) warnings.push(prune.warning);
  // The findings queue: read-only like the rest of status, no cache (a bounded directory read), unmeasured is never zero.
  const proposals = readProposalsSummary(ctx.dir, ctx.now ?? new Date()).summary;
  // The OTHER queue: open, un-acked upstream issues (consumer reports never reach `proposals`). Source repo only, so the
  // line is absent elsewhere; `status` is the one verb that runs the reader and writes the cache `next` reads.
  const upstream = refreshUpstreamCache({ fleetDir: unregisteredCacheDir(ctx.cwd), now: ctx.now ?? new Date() });
  if (upstream.warning) warnings.push(upstream.warning);
  const upstreamLine = upstream.applicable ? renderUpstreamLine({ state: 'ok', record: upstream.record }, ctx.now ?? new Date(), ctx.cmd) : null;
  // The session-log backlog (docs/plans/ship-record-catchup.md §2.7): `status` runs the sibling ship-record CLI as a bounded
  // child (fleet never imports the ship domain) and writes the cache `next` reads. Every repo, every state: unmeasured is a line.
  const records = refreshRecordCache({ cacheDir: unregisteredCacheDir(ctx.cwd), cwd: ctx.cwd, now: ctx.now ?? new Date() });
  if (records.warning) warnings.push(records.warning);
  const recordLine = renderRecordLine({ state: 'ok', record: records.record }, ctx.now ?? new Date(), ctx.cmd);
  // Background-run heartbeats (docs/plans/test-campaign-controls.md §2.1): absent dir says nothing, unreadable says UNMEASURED.
  let runsLine;
  try { runsLine = summariseRuns(listRuns(resolveRunsDir(ctx.cwd).dir, { now: ctx.now ? new Date(ctx.now).getTime() : Date.now() })); } catch (err) { runsLine = `runs: UNMEASURED (${err.message})`; }
  const lines = [renderStatus({ ...status, items: view.items }, { hidden: view.hidden, hosts: hosts.hosts, directives, now: ctx.now, all: Boolean(flags['--all']), unregistered }), prune.line, proposalsLine(proposals, ctx.cmd), ...(upstreamLine ? [upstreamLine] : []), recordLine, ...(runsLine ? [runsLine] : [])];
  lines.push('', ...renderUnregistered(unregistered, { groups: groupUnregistered(unregistered.items), all: Boolean(flags['--all']), tags: archiveTags }));
  if (general.length) lines.push('', 'checks:', ...general.map((f) => `  ${f.level}: ${f.message}`));
  const todo = renderOpenTrains(facts.trains, ctx.cmd);
  if (todo) lines.push('', todo);
  // Two or more ready branches never built together: the clash, if any, would surface only at the full train.
  const probes = listTrains(probesDir(ctx.dir));
  const together = testedTogether(readySet(status), [...facts.trains, ...probes.trains], facts.base?.measure?.ok ? facts.base.measure.oid : null);
  const togetherLine = testedTogetherLine(together, { cmd: ctx.cmd, probeTier: (ctx.config.testCommand ?? []).find((t) => t.stage === 'pre-land')?.name ?? null });
  if (togetherLine) lines.push('', togetherLine);
  for (const t of probes.invalid) warnings.push(`probe record unreadable: ${t.file} (${t.reason})`);
  if (warnings.length) lines.push('', ...warnings.map((w) => `warning: ${w}`));
  return ok({ status: { ...status, items: view.items, hidden: view.hidden, hosts: hosts.hosts, directives: { active: directives.active, unsupported: directives.unsupported, invalid: directives.invalid, complete: directives.complete }, unregistered: { ...unregistered, archiveTags }, prune: statusPruneView(prune.record), proposals, ...(upstream.applicable ? { upstream: upstream.record } : {}), records: records.record, testedTogether: together ? { count: together.count, tested: together.tested, trainId: together.by?.trainId ?? null } : null }, checks: hook.results, warnings, text: lines.join('\n') });
}

/**
 * `status --fetch`: bring the base's remote-tracking ref up to date first. A
 * failure is reported and the run continues on the last fetch — never fatal,
 * never silent.
 */
export function fetchBase(ctx, { git = runGit } = {}) {
  const base = ctx.config.baseBranch;
  // The SAME upstream the measurement will read (an open train's destination first), so the fetch
  // refreshes exactly the ref the overlaps are then measured from.
  const { upstream } = resolveUpstream(ctx.cwd, base, listTrains(ctx.dir).trains);
  // `<remote>/<branch>` - the branch is the UPSTREAM's own name, which need not equal baseBranch.
  const slash = upstream.indexOf('/');
  const remote = slash > 0 ? upstream.slice(0, slash) : 'origin';
  const branch = slash > 0 ? upstream.slice(slash + 1) : base;
  const r = git(['fetch', '--no-tags', remote, branch], ctx.cwd, { timeoutMs: 60_000 });
  return r.ok ? { ok: true, remote, branch } : { ok: false, remote, branch, reason: r.reason ?? 'git fetch failed' };
}

// ── claim ───────────────────────────────────────────────────────────────────

/** `fleet claim` — first registration (blocking gate) or an update (advisory). */
/**
 * What a claim binds: the cwd's branch and toplevel, or with `--worktree <path>` THAT listed worktree's (realpath
 * compared, so a claim made from the wrong directory can name the right one). A detached worktree needs `--id`
 * and binds no branch. Validated before the lock, like every other git fact a claim reads. Warnings are NOT derived
 * here: an update keeps its recorded source, so they come from the retained record (`bindingWarnings`).
 * @returns {{id: string, branch: string|null, worktree: string|null, explicit: boolean}}
 */
export function resolveClaimBinding(ctx, flags, { list = listWorktrees } = {}) {
  const spec = flags['--worktree'];
  let binding;
  if (spec === undefined) {
    const top = repoToplevel(ctx.cwd);
    binding = { id: selfId(ctx, flags), branch: currentBranch(ctx.cwd), worktree: top.ok ? top.dir : null, explicit: false };
  } else {
    const wts = list(ctx.cwd);
    if (!wts.queried) throw new GitUnavailableError(`fleet claim: the worktree list could not be read (${wts.reason})`);
    const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
    const want = real(path.resolve(ctx.cwd, spec));
    const w = want && wts.worktrees.find((x) => !x.bare && !x.missing && real(x.path) !== null && samePathOnPlatform(real(x.path), want));
    if (!w) throw new ArgvError(`fleet claim: --worktree ${spec} is not a listed worktree of this repo (see git worktree list)`);
    if (!w.branch && flags['--id'] === undefined) throw new ArgvError(`fleet claim: --worktree ${spec} is detached — pass --id (a detached worktree binds no branch)`);
    binding = { id: flags['--id'] ?? w.branch, branch: w.branch ?? null, worktree: path.resolve(w.path), explicit: true };
  }
  return binding;
}

/**
 * What a claim record's OWN binding should warn about. Merged evidence retires a claim by its BRANCH: an id that is
 * not the bound branch is how a claim made from the wrong worktree goes unnoticed (plan M12), and a branch-kind
 * claim with no branch (a detached worktree) can never be retired by evidence at all.
 */
export function bindingWarnings(record) {
  const src = record?.source;
  if (src?.kind !== 'branch') return [];
  if (!src.branch) return ['this claim is on a detached worktree and binds no branch: merged evidence can never retire it, so release it when done'];
  return src.branch === record.id ? [] : [`claim id ${record.id} is not its bound branch ${src.branch}: merged evidence retires a claim by its BRANCH — claim from that branch's worktree, or pass --worktree`];
}

/** `missingToolingWarning` for the claim's worktree, as an output line; empty when there is nothing to say or no script path. */
function toolingWarningLine(ctx, worktree) {
  const script = ctx.argv?.[1];
  if (!script) return '';
  const w = missingToolingWarning({ scriptDir: path.dirname(script), worktree });
  return w ? `\nwarning: ${w}` : '';
}

/** The branches of the sessions that would BLOCK this claim on the pre-lock registry read (no merged evidence yet). */
function blockingHolderBranches(facts, id, flags, paths, hasPaths, ctx, ancestors) {
  const cur = facts.registry.sessions.find((s) => s.id === id) ?? null;
  const mode = claimMode(cur);
  const claimPaths = hasPaths || mode === 'new' ? paths : cur.paths;
  const intent = flags['--intent'] ?? cur?.intent;
  const v = decideClaim({
    claim: { id, intent, paths: claimPaths ?? [], knownOverlaps: mode === 'adopt' ? cur.knownOverlaps : [] },
    mode, others: othersFor(facts, id, ctx.now), complete: true, hotFiles: ctx.config.hotFiles ?? [], ancestors,
  });
  const byId = new Map(facts.registry.sessions.map((s) => [s.id, s]));
  return v.conflicts.filter(isBlockingConflict).map((c) => byId.get(c.with)?.source?.branch);
}

/**
 * `claim --base <branch>`: this session is stacked on another UNLANDED local branch, so its overlap is measured from that
 * fork point (recorded as `source.baseRef`; no new registry field, so an older bundle reads the record unchanged). The base
 * itself, or the session's own branch, is an argv error; a branch that does not exist locally is refused before any write.
 * @returns {{name: string, oid: string|null}|null} the stack base and its commit NOW (the fork point recorded with the claim;
 *   the repo's base un-stacks, oid null), or null when none was given
 */
export function stackBaseFrom(ctx, flags, branch) {
  const b = flags['--base'];
  if (b === undefined) return null;
  if (!/^[^\s-][^\s]*$/.test(b) || b.length > 250) throw new ArgvError(`fleet claim: --base ${JSON.stringify(b)} is not a branch name`);
  if (b === ctx.config.baseBranch) return { name: b, oid: null }; // un-stacks a session that was stacked
  if (b === branch) throw new ArgvError(`fleet claim: --base ${b} is this session's own branch — name the branch it is stacked on`);
  const h = headOf(ctx.cwd, `refs/heads/${b}`);
  if (!h.ok) throw new ArgvError(`fleet claim: --base ${b} is not a local branch — fetch or create it first (a stacked base is measured locally)`);
  return { name: b, oid: h.oid, ...forkPointCheck(ctx, b, h.oid, branch) };
}

/**
 * Is the stack base's commit NOW a sound fork point for this session? Only when it is a STRICT ancestor of the session's
 * head: the session then has commits of its own beyond it. An equal tip, or a base that contains the session's head, cannot
 * be told apart from a base fast-forwarded onto the session's work (`X...S` would be empty and the session's files would all
 * read as inherited), so nothing is recorded and overlap is measured from the repo base — the safe side. A fresh branch with
 * no commits yet re-runs `claim --base` after its first commit. Run before the lock, like every other git fact claim reads.
 * @returns {{refused?: string}}
 */
function forkPointCheck(ctx, base, baseOid, branch, { inferred = false } = {}) {
  if (!branch) return {}; // only a branch claim records a fork point
  const head = headOf(ctx.cwd, `refs/heads/${branch}`);
  const rerun = inferred
    ? 're-run claim after the session\'s first commit of its own: the base is inferred again and its fork point recorded'
    : `re-run claim --base ${base} after the session's first commit of its own`;
  const why = (r) => ({ refused: `fork point not recorded — ${r}; overlap is measured from ${ctx.config.baseBranch} (${rerun})` });
  if (!head.ok) return why(`${branch} could not be resolved`);
  if (head.oid === baseOid) return why(`${branch} and ${base} point at the same commit, so ${branch} has no commits of its own to measure`);
  if (!runGit(['merge-base', '--is-ancestor', baseOid, head.oid], ctx.cwd).ok) return why(`${base}'s tip is not an ancestor of ${branch} (it has moved on, or already contains ${branch}'s work)`);
  return {};
}

/**
 * Without `--base`, a branch claim is based on the NEAREST registered session its branch descends from (stack-ancestry.mjs),
 * not the repo base (work-consumer report 2026-11-27). A new claim always takes it; an existing record only when it is not
 * stacked yet, or is stacked on that same branch (a fresh branch's re-claim after its first commit records the fork point).
 * A record stacked on ANOTHER branch is never silently re-pointed: `--base` does that. No ancestor ⇒ null (the repo base).
 * @returns {{name: string, oid: string, inferred: true, refused?: string}|null}
 */
function inferredStackBase(ctx, ancestry, cur, branch) {
  const n = ancestry.nearest;
  if (!n || !branch || !mayInferOnto(cur, n.branch, ctx.config.baseBranch)) return null;
  return { name: n.branch, oid: n.oid, inferred: true, ...forkPointCheck(ctx, n.branch, n.oid, branch, { inferred: true }) };
}

/**
 * The ancestry facts (read before the lock) that still name the SAME session on the locked read: same id, gen, branch and
 * declared base (a tie on one tip was broken by it), not terminal. A retired id reused by another session, or a record moved to another branch, is judged as an ordinary session.
 * @returns {string[]} the ids still exempt
 */
export function sameSessions(facts, sessions) {
  const byId = new Map((sessions ?? []).map((s) => [s.id, s]));
  return facts.filter((a) => {
    const s = byId.get(a.id);
    return s && s.gen === a.gen && s.source?.kind === 'branch' && s.source.branch === a.branch
      && (s.source.baseRef ?? null) === (a.baseRef ?? null) && !isTerminalState(s.state);
  }).map((a) => a.id);
}

/** May an inferred base be recorded on this record (absent = a new claim)? One predicate, read before AND under the lock. */
function mayInferOnto(cur, name, baseBranch) {
  if (claimMode(cur) === 'new') return true;
  if (cur.source?.kind !== 'branch') return false;
  const b = cur.source.baseRef;
  return !b || b === baseBranch || b === name;
}

/**
 * May this claim move a live record onto the branch it is made from? Seen live 2026-12-31: a worker claimed in the main
 * folder, moved to its own worktree, claimed again and stayed bound to the base branch. Only a record on the base branch,
 * or one whose branch no worktree holds and whose id names the claiming branch, moves: a record another worktree really
 * owns is never taken, and an unread worktree list moves nothing off a non-base branch.
 */
function mayRebind(cur, bind, worktrees, baseBranch) {
  if (!cur || isTerminalState(cur.state) || cur.source?.kind !== 'branch') return false;
  const held = cur.source.branch;
  if (!held || !bind.branch || !bind.worktree || bind.branch === held || bind.branch === baseBranch) return false;
  if (held === baseBranch) return true;
  return bind.branch === cur.id && Boolean(worktrees?.queried) && !worktrees.worktrees.some((w) => !w.bare && !w.missing && w.branch === held);
}

/** The other worktree that has branch `id` checked out, when a new claim is being made on the base branch instead. */
function claimElsewhere(id, bind, worktrees, baseBranch) {
  if (bind.explicit || bind.branch !== baseBranch || id === baseBranch || !worktrees?.queried) return null;
  return worktrees.worktrees.find((w) => !w.bare && !w.missing && w.branch === id && !(bind.worktree && samePathOnPlatform(w.path, bind.worktree))) ?? null;
}

export function cmdClaim(ctx, flags) {
  const bind = resolveClaimBinding(ctx, flags);
  const { id, branch } = bind;
  const hasPaths = flags['--paths'] !== undefined;
  const paths = splitPaths(flags['--paths']);
  const pv = validateClaimPatterns(paths);
  if (!pv.ok) throw new ArgvError(`fleet claim: ${pv.errors.join('; ')}`);
  const waiting = waitingFromFlags(flags, ctx);
  const explicitBase = stackBaseFrom(ctx, flags, branch);
  // The `claim` fact profile: every live session's worktree is probed for UNCOMMITTED edits (advisory evidence).
  const gathered = gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, prs: false, patches: false, worktrees: true, untracked: false, uncommitted: 'all' });
  // The registered sessions this branch is stacked on: the inferred base (without --base), and the sessions whose claims
  // never block this one. Measured against the same base overlap is.
  const preCur = gathered.registry.sessions.find((s) => s.id === id) ?? null;
  // The record's own declared base, anchored at its RECORDED fork point (none recorded: no anchor, so not an ancestor once it moves).
  const forkPointOf = (s) => { const fp = stackBaseFor(ctx.dir, s); return fp.ok ? fp.oid : null; };
  const declaredBase = preCur?.source?.kind === 'branch' && preCur.source.baseRef && preCur.source.baseRef !== ctx.config.baseBranch
    ? { name: preCur.source.baseRef, anchor: forkPointOf(preCur) }
    : null;
  const ancestry = stackAncestry(ctx.cwd, {
    branch, selfId: id, sessions: gathered.registry.sessions, baseBranch: ctx.config.baseBranch, declaredBase, forkPointOf,
    baseRev: gathered.base?.measure?.ok ? gathered.base.measure.oid : ctx.config.baseBranch,
    prefer: explicitBase?.name ?? declaredBase?.name ?? null,
  });
  const ancestors = ancestry.ancestors.map((a) => a.id);
  const stackBase = explicitBase ?? inferredStackBase(ctx, ancestry, preCur, branch);
  // Merged evidence only for the holders of an overlap that would BLOCK (judged on the pre-lock read): a merged, clean holder
  // is finished work, not an overlap. The common no-conflict path asks `gh` nothing. A holder registered after this read has
  // no evidence and is judged as before (live) — the safe side.
  const facts = withMergedEvidence(gathered, { cwd: ctx.cwd, env: ctx.env, names: blockingHolderBranches(gathered, id, flags, paths, hasPaths, ctx, ancestors) });
  // A detached `--worktree` claim starts from THAT worktree's HEAD, not the cwd's.
  const start = startOidFor(branch || !bind.worktree ? ctx : { ...ctx, cwd: bind.worktree }, branch, facts.base.measure);
  const startOid = start.ok ? start.oid : null; // claim stays lenient but never substitutes; the reason is surfaced below

  // Gathered BEFORE the lock (a git subprocess), like every other fact this gate reads (audit R1-M1/M2).
  const tracked = trackedFilesOf(ctx.cwd);
  const tx = transact(ctx.dir, (t) => {
    const cur = t.sessions.find((s) => s.id === id) ?? null;
    const mode = claimMode(cur);
    const elsewhere = mode === 'new' ? claimElsewhere(id, bind, gathered.worktrees, ctx.config.baseBranch) : null;
    if (elsewhere) return { code: 'elsewhere', reason: `branch ${id} is checked out in ${elsewhere.path}, but this claim was made on ${bind.branch} in ${bind.worktree} — nothing was claimed; run the claim from ${elsewhere.path}, or add ${renderCommand(['--worktree', elsewhere.path])}` };
    const rebind = mayRebind(cur, bind, gathered.worktrees, ctx.config.baseBranch);
    // `--worktree` fills an adopted session's missing worktree once; a recorded one is never re-pointed.
    if (!rebind && bind.explicit && cur && !isTerminalState(cur.state) && cur.worktree && !samePathOnPlatform(cur.worktree, bind.worktree)) {
      return { code: 'argv', reason: `fleet claim: ${id} is already bound to ${cur.worktree} — a claim's worktree is never re-pointed (release it and claim again)` };
    }
    // ...and only with the worktree that has the claim's OWN branch checked out: a record whose source names one branch
    // and whose worktree holds another would scan, archive and retire the wrong work.
    const curBranch = cur?.source?.branch ?? null;
    if (!rebind && bind.explicit && cur && !isTerminalState(cur.state) && curBranch && bind.branch !== curBranch) {
      return { code: 'argv', reason: `fleet claim: --worktree ${bind.worktree} has ${bind.branch ?? 'a detached HEAD'} checked out, but ${id} is bound to branch ${curBranch} — name the worktree that has ${curBranch} checked out` };
    }
    const intent = flags['--intent'] ?? (mode === 'adopt' ? cur.intent : undefined);
    if (intent === undefined || String(intent).trim() === '') return { code: 'argv', reason: 'fleet claim: --intent is required to register a new session' };
    const claimPaths = hasPaths || mode === 'new' ? paths : cur.paths;
    const verdict = decideClaim({
      claim: { id, intent, paths: claimPaths, knownOverlaps: mode === 'adopt' ? cur.knownOverlaps : [] },
      mode, others: othersFor(facts, id, ctx.now, t.sessions), complete: t.complete, hotFiles: ctx.config.hotFiles ?? [],
      trackedFiles: tracked, ancestors: sameSessions(ancestry.ancestors, t.sessions),
    });
    const blocking = verdict.conflicts.filter(isBlockingConflict);
    const overriding = Boolean(flags['--override']) && blocking.length > 0 && verdict.verdict !== 'refused';
    if (verdict.verdict === 'refused' || (verdict.verdict === 'blocked' && !overriding)) return { verdict, mode };

    const stamp = nowIso(ctx);
    const fresh = mode === 'new';
    const gen = fresh ? (cur ? cur.gen + 1 : 1) : cur.gen;
    const kind = fresh ? 'branch' : cur.source.kind;
    // An inferred base is re-judged on the fresh read: a record stacked elsewhere since the pre-lock read keeps its base.
    const stack = stackBase?.inferred && !mayInferOnto(cur, stackBase.name, ctx.config.baseBranch) ? null : stackBase;
    // The fork point (the stack base's COMMIT at claim, stack-bases.mjs): one immutable, create-only record per (id, gen, base),
    // written FIRST under the lock, before any session record (the --override writes included), so a throw here leaves no
    // session written. A repeat keeps the first; nothing is ever overwritten or deleted (audit R4/R5); un-stacking
    // (--base <the repo base>) just stops naming one; a base that does not predate the session's own commits records none.
    if (stack?.oid && !stack.refused && kind === 'branch') writeStackBase(ctx.dir, { id, gen, base: stack.name, oid: stack.oid, at: stamp });
    const known = [];
    if (overriding) {
      for (const c of blocking) {
        known.push({ with: c.with, by: 'human (--override)', at: stamp, note: 'override of a blocked claim' });
        const other = t.sessions.find((s) => s.id === c.with);
        t.writeSession({ ...other, rev: other.rev + 1, updatedAt: stamp, knownOverlaps: [...other.knownOverlaps, { with: id, by: 'human (--override)', at: stamp, note: 'override of a blocked claim' }] });
      }
    }
    const base = fresh
      ? { gen, ready: null, waitingOn: [], knownOverlaps: [], createdAt: stamp, state: 'working', startOid,
        source: { kind: 'branch', branch, repo: null, prNumber: null, headRepo: null, headRef: branch, baseRef: stack?.name ?? ctx.config.baseBranch } }
      : { gen: cur.gen, ready: cur.ready, waitingOn: cur.waitingOn, knownOverlaps: cur.knownOverlaps, createdAt: cur.createdAt, state: cur.state, startOid: cur.startOid,
        source: stack && cur.source.kind === 'branch' ? { ...cur.source, baseRef: stack.name } : cur.source };
    if (flags['--host-session'] !== undefined) writeHost(ctx.dir, { id, hostSession: flags['--host-session'], at: stamp });
    // Before the record is written: no release may apply a stale work-gone while the new session already exists.
    // Every written claim cancels, not only a new one: re-claiming is how a failed cancel is retried.
    const cancel = cancelRepoWorkGone(ctx);
    // A rebound record starts over on the new branch: a ready mark or start point of the old one says nothing about it.
    const moved = rebind ? { ready: null, state: 'working', startOid,
      source: { ...cur.source, branch, headRef: branch, baseRef: stack?.name ?? ctx.config.baseBranch } } : {};
    const record = t.writeSession({
      schemaVersion: 1, rev: cur ? cur.rev + 1 : 1, id, ...base, ...moved,
      worktree: fresh || rebind ? bind.worktree : (cur.worktree ?? (bind.explicit ? bind.worktree : null)), intent, paths: claimPaths,
      waitingOn: applyWaiting(base.waitingOn, waiting), knownOverlaps: [...base.knownOverlaps, ...known],
      leaseExpiresAt: leaseIso(ctx), updatedAt: stamp,
    });
    return { verdict: overriding ? { ...verdict, overridden: true } : verdict, mode, record, stack, cancel };
  });
  if (!tx.ok) return lockFailed();
  const v = tx.value;
  if (v.code === 'argv') throw new ArgvError(v.reason);
  if (v.code === 'elsewhere') return refused(v.reason);
  const forkRefused = v.record && v.record.source.kind === 'branch' ? v.stack?.refused : undefined;
  const broad = v.record ? broadClaimPatterns(v.record.paths) : [];
  if (forkRefused) process.stderr.write(`warning: fleet claim ${v.stack.inferred ? 'inferred base' : '--base'} ${v.stack.name}: ${forkRefused}\n`);
  // Stacked on more than one registered branch that cannot be ordered: no base is guessed; --base names one.
  const ambiguous = v.record && !explicitBase && !v.stack && ancestry.ambiguous
    ? `${id} descends from more than one session's branch (${ancestry.ambiguous.join(', ')}), so no stack base was inferred and overlap is measured from ${ctx.config.baseBranch}; name the one it is stacked on with --base`
    : null;
  if (ambiguous) process.stderr.write(`warning: fleet claim: ${ambiguous}\n`);
  // Declared stacked on a live session's branch that is no longer history of this one, with no fork point recorded to anchor
  // it: that session's claim is judged like any other. Read from the pre-lock record, so a BLOCKED claim (no record) says it too.
  const declaredLive = declaredBase && gathered.registry.sessions.some((s) => s.id !== id && !isTerminalState(s.state) && s.source?.kind === 'branch' && s.source.branch === declaredBase.name);
  const unanchored = ancestry.queried && !explicitBase && declaredLive && !declaredBase.anchor && !v.stack
    && !ancestry.ancestors.some((a) => a.branch === declaredBase.name)
    ? `${id} is stacked on ${declaredBase.name}, which is no longer history of this branch (it moved on or was rewritten), and no fork point was recorded (the claim came before a commit of its own), so ${declaredBase.name}'s claim is judged like any other; restack onto ${declaredBase.name}, then re-run claim`
    : null;
  if (unanchored) process.stderr.write(`warning: fleet claim: ${unanchored}\n`);
  const workGoneWarning = cancelFailedLine(v.cancel, { cmd: ctx.cmd, ids: [id] });
  const text = renderClaimVerdict(v.verdict, { id, cmd: ctx.cmd, measure: facts.base.measure, baseName: ctx.config.baseBranch, sharedConfig: ctx.config })
    + (!start.ok && v.mode === 'new' && v.record ? `
warning: startOid not recorded — ${start.reason}` : '')
    + (v.record && v.stack?.inferred ? `\nstacked on ${v.stack.name} (inferred: the nearest registered branch this one descends from; --base overrides)` : '')
    + (v.record ? `\n${v.mode === 'new' ? 'registered' : 'updated'} ${id} (gen ${v.record.gen}, rev ${v.record.rev}): ${v.record.intent}${v.verdict.overridden ? '\n  --override: recorded as a known overlap on both sessions' : ''}` : '')
    + (v.record ? bindingWarnings(v.record).map((w) => `\nwarning: ${w}`).join('') : '')
    + (broad.length ? `\nwarning: broad claim ${broad.join(', ')} — it overlaps every sibling that touches that folder and blocks them whether or not their files meet; claim the files you will edit (${ctx.cmd} claim --paths <those files>, which replaces this claim's paths)` : '')
    + (v.record ? toolingWarningLine(ctx, v.record.worktree) : '')
    + (workGoneWarning ? `\n${workGoneWarning}` : '');
  const good = v.verdict.verdict === 'ok' || v.verdict.verdict === 'warn' || v.verdict.overridden;
  return {
    ok: Boolean(good), code: good ? 'ok' : 'refused', id, mode: v.mode, verdict: v.verdict.verdict, overridden: Boolean(v.verdict.overridden),
    ...(!start.ok && v.mode === 'new' ? { startOidWarning: start.reason } : {}),
    ...(forkRefused ? { stackBaseWarning: forkRefused } : {}),
    ...(v.stack?.inferred && v.record ? { stackBaseInferred: v.stack.name } : {}),
    ...(ambiguous ? { stackBaseAmbiguous: ancestry.ambiguous } : {}),
    ...(unanchored ? { stackBaseUnanchored: unanchored } : {}),
    ...(broad.length ? { broadPatterns: broad } : {}),
    ...(workGoneWarning ? { workGoneWarning } : {}),
    conflicts: v.verdict.conflicts, ...(v.verdict.reason ? { reason: v.verdict.reason } : {}), ...(v.record ? { record: v.record } : {}), text,
  };
}

// ── add (adoption) ──────────────────────────────────────────────────────────

/**
 * A branch that exists only as a remote-tracking ref (`refs/remotes/<remote>/<name>`), made local so it can be adopted
 * (fleet feedback #4: `fleet add <branch>` refused a branch a teammate had pushed). Creates `<name>` from the remote ref with
 * NO tracking configuration (so rolling it back is just the ref) and NO checkout. Never overwrites a branch: a local branch of that name is the caller's to use.
 * A symbolic ref at the name is refused by a best-effort check that is NOT atomic with the create: a symref made by another process in between can still be replaced on a Git whose update-ref reads a dangling symref as absent. Ambiguity (the name on two
 * remotes) is refused, naming both — a guess would adopt the wrong tip.
 * @returns {{ok: true, created: string}|{ok: false, reason: string}|null} null when there is nothing to create (no remote ref)
 */
export function materializeRemoteBranch(cwd, name, { git = runGit } = {}) {
  if (!git(['check-ref-format', '--branch', name], cwd).ok) return null;
  // Candidates come from the CONFIGURED remote names - a remote name may itself contain slashes (`team/origin`), so the ref is never
  // split on its first segment. (A branch literally named `HEAD` cannot exist - check-ref-format refuses it - so a nested
  // `feature/HEAD` is an ordinary branch.)
  const remotes = git(['remote'], cwd);
  if (!remotes.ok) return { ok: false, reason: `could not list remotes (${remotes.stderr?.trim() || remotes.reason || 'git failed'})` };
  const exact = remotes.stdout.split('\n').map((r) => r.trim()).filter(Boolean)
    .map((r) => `refs/remotes/${r}/${name}`)
    .filter((ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).ok);
  if (!exact.length) return null;
  // Overlapping remote names (`team` and `team/origin`) share a ref namespace: `refs/remotes/team/origin/x` could be remote `team`'s branch
  // `origin/x` or remote `team/origin`'s branch `x`. Ownership cannot be established from the ref alone, so refuse rather than guess.
  const names = remotes.stdout.split('\n').map((r) => r.trim()).filter(Boolean);
  const overlap = names.find((a) => names.some((b) => b !== a && b.startsWith(`${a}/`)));
  if (overlap) return { ok: false, reason: `the remotes ${names.filter((n) => n === overlap || n.startsWith(`${overlap}/`)).join(', ')} overlap in one ref namespace, so which of them owns ${exact[0]} cannot be told from the ref — create the local branch you mean yourself` };
  if (exact.length > 1) return { ok: false, reason: `branch ${name} exists on several remotes (${exact.map((r) => r.slice('refs/remotes/'.length)).join(', ')}) — create the local branch you mean first, with exactly one of: ${exact.map((r) => `git branch ${renderCommand([name, r.slice('refs/remotes/'.length)])}`).join(' | ')}` };
  // Read the FULLY QUALIFIED remote ref's commit FIRST (a local branch named `origin/x` must not be able to shadow it), then create
  // the local ref at exactly that oid, only if it does not exist (an all-zero old value): ONE atomic step that both creates it
  // and fixes the oid rollback will compare against, with no window for another process to move it in between.
  const full = exact[0];
  const tip = git(['rev-parse', '--verify', `${full}^{commit}`], cwd);
  if (!tip.ok) return { ok: false, reason: `could not read ${full} (${tip.reason})` };
  const oid = tip.stdout.trim();
  // A symbolic ref at the name (dangling or not) is refused HERE, not left to `update-ref`: a Git older than the one that
  // refuses it (measured: 2.48.1 replaces it, 2.56.0 refuses) reads a dangling symref as "does not exist" for the all-zero
  // old value and overwrites it. `symbolic-ref -q` exits 0 for any symbolic ref. A symref created between this check and the
  // update below is the one residual window; it loses nothing (the replaced symref pointed at no commit).
  if (git(['symbolic-ref', '-q', `refs/heads/${name}`], cwd).ok) {
    return { ok: false, reason: `refs/heads/${name} is a symbolic ref (dangling or not) — remove or repoint it, or create the branch yourself` };
  }
  // --no-deref: create THE ref, never whatever a symbolic ref created since the check points to.
  const made = git(['update-ref', '--no-deref', '-m', `fleet add: created from ${full.slice('refs/remotes/'.length)}`, `refs/heads/${name}`, oid, '0'.repeat(oid.length)], cwd);
  return made.ok ? { ok: true, created: full.slice('refs/remotes/'.length), oid } : { ok: false, reason: `could not create ${name} from ${full} (${made.reason ?? made.stderr?.trim() ?? 'unknown'})` };
}

/**
 * `fleet add <branch|#PR|--all>` — adopt work that already exists. Advisory only; never blocks.
 *
 * A branch only a remote has is made local BEFORE the facts are read, so adoption sees it like any other. Order and recovery:
 * the ref is created first (an atomic `git branch`: a concurrent creator makes it fail, never overwrite), adoption persists the
 * session, and if NOTHING was adopted (refused, failed, already tracked, or a throw) the ref this call created is removed with a
 * compare-and-swap on the oid it created - a branch someone moved or made since is never deleted.
 */
export function cmdAdd(ctx, flags, positionals) {
  const name = !flags['--all'] && positionals.length === 1 ? positionals[0] : null;
  let materialized = null;
  if (name && !name.startsWith('#') && !runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`], ctx.cwd).ok) {
    materialized = materializeRemoteBranch(ctx.cwd, name);
    if (materialized && !materialized.ok) return refused(materialized.reason);
  }
  /**
   * Remove the ref THIS call created - under the registry lock adoption uses, so a concurrent `fleet add` that adopted the
   * branch in the meantime (a non-terminal session bound to it) keeps it - and with a compare-and-swap on the oid it created,
   * so a branch someone moved is never deleted. Reports what actually happened; never claims a removal it did not make.
   * @returns {string} one sentence
   */
  const undo = () => {
    const where = `the local branch ${name} this call created from ${materialized.created}`;
    const manual = `git branch -d ${renderCommand([name])}`;
    const tx = transact(ctx.dir, (t) => {
      if (t.sessions.some((x) => !isTerminalState(x.state) && x.source?.branch === name)) return 'kept';
      // A worktree that checked the new branch out meanwhile keeps it (update-ref would not protect it, `git branch -d` does).
      const wts = listWorktrees(ctx.cwd);
      if (!wts.queried) return { ok: false, reason: `worktrees not listed: ${wts.reason}` };
      if (wts.worktrees.some((w) => w.branch === name)) return 'checked-out';
      // --no-deref: the exact ref this call created, never a symbolic ref someone put in its place.
      return runGit(['update-ref', '--no-deref', '-d', `refs/heads/${name}`, materialized.oid], ctx.cwd);
    });
    if (!tx.ok) return `(${where} could NOT be removed: the registry lock was busy — remove it yourself if unwanted: ${manual})`;
    if (tx.value === 'kept') return `(${where} was KEPT: another session adopted it meanwhile)`;
    if (tx.value === 'checked-out') return `(${where} was KEPT: a worktree has it checked out meanwhile)`;
    return tx.value.ok ? `(${where} was removed again: nothing was adopted)`
      : `(${where} was NOT removed (${tx.value.reason}) — it moved or is locked; inspect it, then remove it yourself if unwanted: ${manual})`;
  };
  let res;
  try { res = adoptOnce(ctx, flags, positionals); } catch (e) {
    if (materialized?.ok) process.stderr.write(`${undo()}\n`);
    throw e;
  }
  if (!materialized?.ok) return res;
  if (res.ok && res.added?.length) {
    return { ...res, createdFrom: materialized.created, text: [`created local branch ${name} from ${materialized.created} (nothing checked out)`, res.text].join('\n') };
  }
  return { ...res, text: [res.text, undo()].join('\n') };
}

function adoptOnce(ctx, flags, positionals) {
  if (flags['--all'] && positionals.length) throw new ArgvError('fleet add: pass a branch/#PR OR --all, not both');
  if (!flags['--all'] && !positionals.length) throw new ArgvError('fleet add: pass a branch, #<PR> or --all');
  if (flags['--all'] && flags['--id']) throw new ArgvError('fleet add: --id cannot be combined with --all');
  const facts = gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, prs: Boolean(positionals[0]?.startsWith('#')), patches: false, worktrees: true, untracked: false });
  // Where each adopted branch is checked out: recorded, so every reader (release first) sees the same worktree.
  const worktreeOf = (branch) => (branch && facts.worktrees.queried ? facts.worktrees.worktrees.find((w) => !w.bare && w.branch === branch)?.path ?? null : null);
  const targets = [];
  const base = ctx.config.baseBranch;
  if (flags['--all']) {
    const tracked = new Set(facts.registry.sessions.filter((s) => !isTerminalState(s.state)).map((s) => s.id));
    for (const b of facts.branches.branches ?? []) if (b.name !== base && b.ahead > 0 && !tracked.has(b.name)) targets.push({ id: b.name, branch: b.name, kind: 'branch' });
    if (!facts.branches.queried) return failed(`branches not queried (${facts.branches.reason})`);
  } else if (positionals[0].startsWith('#')) {
    const n = Number.parseInt(positionals[0].slice(1), 10);
    if (!Number.isInteger(n) || n <= 0) throw new ArgvError(`fleet add: ${JSON.stringify(positionals[0])} is not a PR number`);
    if (!facts.prs.queried) return refused(`PRs not queried (${facts.prs.reason}) — cannot adopt #${n}`);
    const pr = facts.prs.prs.find((p) => p.number === n);
    if (!pr) return refused(`no open PR #${n} found`);
    const src = prSourceIdentity(pr);
    // A fork PR's head name may equal an unrelated local branch: never alias it.
    if (pr.isCrossRepository) { src.branch = null; src.headRef = pr.headRef; }
    targets.push({ id: flags['--id'] ?? `pr-${n}`, branch: src.branch, kind: 'pr', source: src, intent: pr.title, headOid: pr.headOid });
  } else {
    const name = positionals[0];
    if (!(facts.branches.branches ?? []).some((b) => b.name === name)) return refused(`no local branch ${name}`);
    targets.push({ id: flags['--id'] ?? name, branch: name, kind: 'branch' });
  }
  if (!targets.length) return ok({ added: [], skipped: [], warnings: [], text: 'nothing to adopt' });
  for (const t of targets) {
    if (t.kind === 'branch') {
      const s = tipSubject(ctx.cwd, `refs/heads/${t.branch}`);
      t.intent = s.ok && s.subject ? s.subject : t.branch;
    }
    if (t.kind === 'branch') {
      const so = startOidFor(ctx, t.branch, facts.base.measure);
      // Adoption without a known start is unsafe for the new-vs-adopt contract: refuse, naming the branch and why.
      if (!so.ok) return failed(`cannot adopt ${t.branch}: ${so.reason} (${so.kind}) — nothing was adopted`, { kind: so.kind });
      t.startOid = so.oid;
    } else t.startOid = null;
  }

  const tx = transact(ctx.dir, (tr) => {
    const added = []; const skipped = []; const warnings = [];
    let cancel = null;
    for (const t of targets) {
      const cur = tr.sessions.find((s) => s.id === t.id) ?? null;
      if (cur && !isTerminalState(cur.state)) { skipped.push({ id: t.id, reason: 'already tracked' }); continue; }
      const v = decideClaim({ claim: { id: t.id, intent: t.intent, paths: [], knownOverlaps: [] }, mode: 'adopt', others: othersFor(facts, t.id, ctx.now, tr.sessions), complete: tr.complete, hotFiles: ctx.config.hotFiles ?? [] });
      if (v.verdict === 'refused') return { verdict: v };
      if (v.verdict === 'warn') warnings.push({ id: t.id, conflicts: v.conflicts });
      const stamp = nowIso(ctx);
      if (!added.length) cancel = cancelRepoWorkGone(ctx);
      const rec = tr.writeSession({
        schemaVersion: 1, rev: cur ? cur.rev + 1 : 1, id: t.id,
        source: t.source ?? { kind: 'branch', branch: t.branch, repo: null, prNumber: null, headRepo: null, headRef: t.branch, baseRef: base },
        worktree: t.kind === 'branch' ? worktreeOf(t.branch) : null, intent: t.intent, paths: [], state: 'working', gen: cur ? cur.gen + 1 : 1, startOid: t.startOid,
        waitingOn: [], ready: null, knownOverlaps: [], leaseExpiresAt: leaseIso(ctx), updatedAt: stamp, createdAt: stamp,
      });
      added.push(rec.id);
    }
    return { added, skipped, warnings, cancel };
  });
  if (!tx.ok) return lockFailed();
  if (tx.value.verdict) return refused(tx.value.verdict.reason, { verdict: 'refused' });
  const { added, skipped, warnings, cancel } = tx.value;
  const lines = [];
  if (added.length) lines.push(`adopted: ${added.join(', ')}`);
  for (const s of skipped) lines.push(`skipped ${s.id}: ${s.reason}`);
  for (const w of warnings) lines.push(`WARN ${w.id}: overlaps ${w.conflicts.filter((c) => !c.hotOnly).map((c) => c.with).join(', ')} (advisory)`);
  const workGoneWarning = added.length ? cancelFailedLine(cancel, { cmd: ctx.cmd, ids: added }) : null;
  if (workGoneWarning) lines.push(workGoneWarning);
  return ok({ added, skipped, warnings, ...(workGoneWarning ? { workGoneWarning } : {}), text: lines.join('\n') || 'nothing to adopt' });
}

// ── ready / touch ───────────────────────────────────────────────────────────

/** `fleet ready` — record the current head as ready; renews the lease. */
export function cmdReady(ctx, flags) {
  const id = selfId(ctx, flags);
  const waiting = waitingFromFlags(flags, ctx);
  const readyFacts = gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, prs: false, patches: false, worktrees: false, untracked: false });
  const peek = readyFacts.registry.sessions.find((s) => s.id === id);
  if (!peek || isTerminalState(peek.state)) return refused(`no live session ${id} — run \`${ctx.cmd} claim\` first`);
  let oid;
  if (peek.source.kind === 'pr') {
    const prs = listPullRequests(ctx.cwd, { env: ctx.env });
    if (!prs.queried) return refused(`PRs not queried (${prs.reason}) — cannot verify the PR head for ${id}`);
    const pr = prs.prs.find((p) => p.number === peek.source.prNumber);
    if (!pr) return refused(`PR #${peek.source.prNumber} is not open`);
    const m = materializePrRef(ctx.cwd, pr.number, pr.headOid);
    if (!m.ok) return refused(m.reason);
    oid = m.oid;
  } else {
    const h = peek.source.branch ? headOf(ctx.cwd, `refs/heads/${peek.source.branch}`) : headOf(ctx.cwd, 'HEAD');
    if (!h.ok) return refused(`cannot resolve the head of ${peek.source.branch ?? 'HEAD'}: ${h.reason}`);
    oid = h.oid;
    // The mark must be about the work in front of the caller, not a branch some other folder holds.
    const here = headOf(ctx.cwd, 'HEAD');
    if (!here.ok || here.oid !== oid) {
      return refused(`${id} is bound to branch ${peek.source.branch ?? '(detached)'} at ${oid.slice(0, 12)}, but this folder's head is ${here.ok ? here.oid.slice(0, 12) : 'unreadable'} — nothing was marked ready; run \`${ctx.cmd} ready --id ${id}\` from the worktree that has that branch checked out, or \`${ctx.cmd} claim --id ${id}\` from this folder first`);
    }
  }
  // What the mark would not hold: nothing to land is refused, and work left uncommitted is said.
  const loose = peek.source.kind === 'branch' ? uncommittedFiles(ctx.cwd) : [];
  const named = loose.length ? `${loose.slice(0, 5).join(', ')}${loose.length > 5 ? ` and ${loose.length - 5} more` : ''}` : '';
  if (peek.source.kind === 'branch' && readyFacts.base.measure.ok) {
    const ahead = runGit(['rev-list', '--count', `${readyFacts.base.measure.oid}..${oid}`], ctx.cwd);
    if (ahead.ok && ahead.stdout.trim() === '0') {
      return refused(`${id} has no commit that ${ctx.config.baseBranch} lacks, so there is nothing to mark ready — ${named
        ? `uncommitted: ${named}; commit your work, then run ready again`
        : `commit your work first, or if it already landed run \`${ctx.cmd} release --id ${id}\``}`);
    }
  }
  const looseLine = named ? [`warning: ${loose.length} uncommitted file(s) are not in this mark: ${named}`] : [];
  // Checks opted into `runIn: ["ready"]` run BEFORE the mark, outside the lock (slow, consumer-owned).
  const gate = readyChecks({ cwd: ctx.cwd, config: ctx.config, session: peek, oid, baseOid: readyFacts.base.measure.ok ? readyFacts.base.measure.oid : null });
  const gateLines = gate.findings.map((f) => `  ${f.level}: ${f.message}`);
  if (gate.blocks) {
    const reason = `${gate.blocks} — ${id} was NOT marked ready`;
    return refused(reason, { checks: gate.results, text: [`REFUSED: ${reason}`, ...gateLines].join('\n') });
  }
  // Advisory (never blocks): files whose CRLF/LF endings flipped bury the real change (fleet feedback #7).
  const eol = eolFlips(ctx.cwd, readyFacts.base.measure.ok ? readyFacts.base.measure.oid : null, oid);
  // Advice only (`ready` carries no test evidence): a branch that changes shared test files should run the fast tier first.
  const baseForShared = readyFacts.base.measure.ok ? readyFacts.base.measure.oid : null;
  const sharedDiff = baseForShared ? changedFiles(ctx.cwd, baseForShared, oid) : { queried: false, files: [] };
  const shared = sharedDiff.queried ? sharedSurfaceTouched(sharedDiff.files, ctx.config.sharedSurfaces) : [];
  const sharedReach = shared.length ? testsLoadingAt(ctx.cwd, oid, shared) : null;
  const sharedChecked = sharedDiff.queried;
  // An unmeasured diff is SAID: an empty `touched` must never read as "checked, nothing shared".
  const sharedLine = sharedChecked ? sharedSurfaceLine(shared, ctx.config.sharedSurfaces, ctx.cmd, sharedReach)
    : (ctx.config.sharedSurfaces?.globs?.length === 0 ? null : `note: shared test files were not checked (${baseForShared ? sharedDiff.reason ?? 'the changed files could not be read' : 'base not measured'})`);
  const tx = transact(ctx.dir, (t) => {
    const cur = t.sessions.find((s) => s.id === id);
    if (!cur || isTerminalState(cur.state)) return { gone: true };
    const stamp = nowIso(ctx);
    return { record: t.writeSession({
      ...cur, rev: cur.rev + 1, state: 'ready', ready: { oid, at: stamp }, waitingOn: applyWaiting(cur.waitingOn, waiting),
      leaseExpiresAt: leaseIso(ctx), updatedAt: stamp,
    }) };
  });
  if (!tx.ok) return lockFailed();
  if (tx.value.gone) return refused(`session ${id} is no longer live`);
  // Work only this disk holds is the highest-severity case (plan u): say so at the checkpoint where it matters.
  // Advisory: `ready` still succeeds, but a count that could not be taken is said, never read as "all pushed".
  const branch = peek.source.kind === 'branch' ? peek.source.branch : null;
  const unpushed = branch ? unpushedCount(ctx.cwd, branch) : null;
  const pushLine = !unpushed ? []
    : !unpushed.ok ? [`note: could not check whether ${branch}'s commits are held by a remote ref (${unpushed.reason})`]
      : unpushed.count > 0 ? [`warning: ${unpushed.count} commit(s) on ${branch} are held by no remote ref — push your branch (pushing the base still needs the user)`] : [];
  // fullSuite: "train": the mark says the full suite is the train's, so the deferral is on record where the session reads it.
  const deferred = fullSuiteOf(ctx) === 'train';
  const suiteLine = deferred ? [`full suite: deferred to the train (.fleet.json fullSuite: "train") — \`${ctx.cmd} land\` is its one full-suite run; your plan's test log says "${FULL_SUITE_LOG_LINE}"`] : [];
  const landingLine = landingOf(ctx) === 'rollup' ? [landingRollupLine(ctx.cmd)] : [];
  return ok({ id, record: tx.value.record, checks: gate.results, fullSuite: deferred ? 'deferred-to-train' : 'session', ...(unpushed ? { unpushed } : {}), eol: eolJson(eol), sharedSurface: { checked: sharedChecked, touched: shared, run: ctx.config.sharedSurfaces?.run ?? null, ...(sharedReach ? { tests: sharedReach.ok ? sharedReach.tests : null, unread: sharedReach.ok ? sharedReach.unread : null, testsUnavailable: sharedReach.ok ? null : sharedReach.reason } : {}) }, text: [`ready: ${id} @ ${oid.slice(0, 12)} (lease renewed)`, ...gateLines, ...looseLine, ...eolFlipLines(eol), ...(sharedLine ? [sharedLine] : []), ...pushLine, ...suiteLine, ...landingLine].join('\n') });
}

/** Modified and untracked paths of the worktree at `cwd`; empty when git cannot say (the head checks above still apply). */
function uncommittedFiles(cwd) {
  const r = runGit(['status', '--porcelain', '-z', '--untracked-files=normal'], cwd, { timeoutMs: 30_000 });
  return r.ok ? [...new Set(parsePorcelainZ(r.stdout).map((e) => e.path))] : [];
}

/**
 * Commits on `branch` that no remote-tracking ref holds. A count that could not be taken is `{ok:false, reason}`,
 * never a guessed 0.
 * @returns {{ok: true, count: number} | {ok: false, reason: string}}
 */
export function unpushedCount(cwd, branch, { git = runGit } = {}) {
  const r = git(['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes'], cwd);
  if (!r.ok) return { ok: false, reason: `git rev-list failed: ${r.reason ?? 'unknown'}` };
  const n = Number.parseInt(String(r.stdout).trim(), 10);
  return Number.isInteger(n) ? { ok: true, count: n } : { ok: false, reason: `unreadable count ${JSON.stringify(String(r.stdout).trim())}` };
}

/** `fleet touch` — explicit heartbeat. */
export function cmdTouch(ctx, flags) {
  const id = selfId(ctx, flags);
  const waiting = waitingFromFlags(flags, ctx);
  const tx = transact(ctx.dir, (t) => {
    const cur = t.sessions.find((s) => s.id === id);
    if (!cur || isTerminalState(cur.state)) return { gone: true };
    // Decided against the record read INSIDE the transaction, so a wait another command added a moment ago is still there to keep.
    const notWaiting = waiting.removes.filter((r) => !cur.waitingOn.some((x) => x.kind === r.kind && x.ref === r.ref)).map((r) => `${r.kind}:${r.ref}`);
    return { record: t.writeSession({ ...cur, rev: cur.rev + 1, waitingOn: applyWaiting(cur.waitingOn, waiting), leaseExpiresAt: leaseIso(ctx), updatedAt: nowIso(ctx) }), notWaiting };
  });
  if (!tx.ok) return lockFailed();
  if (tx.value.gone) return refused(`no live session ${id} — run \`${ctx.cmd} claim\` first`);
  const { notWaiting } = tx.value;
  return ok({
    id, record: tx.value.record, ...(waiting.removes.length ? { notWaiting } : {}),
    text: `touched: ${id} (lease until ${tx.value.record.leaseExpiresAt})${notWaiting.map((n) => `\nwas not waiting on ${n}`).join('')}`,
  });
}

// ── hold / repair ───────────────────────────────────────────────────────────

/** `fleet hold on|off [--reason]`. */
export function cmdHold(ctx, flags, positionals) {
  const mode = positionals[0];
  if (mode !== 'on' && mode !== 'off') throw new ArgvError('fleet hold: expected "on" or "off"');
  if (flags['--note'] !== undefined && mode !== 'off') throw new ArgvError('fleet hold: --note goes with "hold off" (it posts the resume note)');
  if (flags['--notify'] && mode !== 'on') throw new ArgvError('fleet hold: --notify goes with "hold on" (it posts a pause directive)');
  const by = flags['--id'] ?? currentBranch(ctx.cwd);
  // Every hold transition is an EVENT identified by `at` (off included), so a pause/resume directive can
  // cite exactly one of them; the hold and its directive share one transaction and one timestamp.
  const stamp = nowIso(ctx);
  const tx = transact(ctx.dir, (t) => {
    const hold = t.writeHold(mode === 'on'
      ? { held: true, by, reason: flags['--reason'] ?? null, at: stamp }
      : { held: false, by, reason: null, at: stamp });
    const post = (kind, note) => writeDirective(ctx.dir, {
      schemaVersion: 1, id: newDirectiveId(ctx.now), to: 'all', kind, reason: { kind: 'hold', ref: stamp, ...(note ? { note } : {}) },
      by: by ?? 'coordinator', createdAt: stamp, expiresAt: new Date(ctx.now.getTime() + 24 * 3_600_000).toISOString(), acks: [],
    });
    const directive = mode === 'off' && flags['--note'] !== undefined ? post('resume', flags['--note'])
      : mode === 'on' && flags['--notify'] ? post('pause', flags['--reason'] ?? null) : null;
    return { hold, directive };
  });
  if (!tx.ok) return lockFailed();
  const { hold, directive } = tx.value;
  const head = mode === 'on' ? `HOLD on heavy runs${flags['--reason'] ? `: ${flags['--reason']}` : ''}` : 'hold released';
  return ok({ hold, ...(directive ? { directive } : {}), text: directive ? `${head}\n  posted ${directive.kind} directive ${directive.id} to all (cites hold event ${stamp})` : head });
}

/** `fleet repair --quarantine <file>` — human-run; moves, never deletes. */
export function cmdRepair(ctx, flags) {
  const file = flags['--quarantine'];
  if (!file) throw new ArgvError('fleet repair: --quarantine <file> is required');
  const tx = transact(ctx.dir, () => quarantine(ctx.dir, file));
  if (!tx.ok) return lockFailed();
  return tx.value.ok ? ok({ quarantined: file, to: tx.value.to, text: `quarantined ${file} -> ${tx.value.to}` }) : refused(tx.value.reason);
}

// ── start ───────────────────────────────────────────────────────────────────

/** Deterministic chip names: a slug of the task plus a 4-hex digest of (index, task). */
export function chipNameFor(task, index) {
  const slug = task.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'task';
  const h = crypto.createHash('sha1').update(`${index}:${task}`).digest('hex').slice(0, 4);
  return `${slug}-${h}`;
}

function removeChip(ctx, p) {
  runGit(['worktree', 'remove', '--force', p.dir], ctx.cwd);
  runGit(['worktree', 'prune'], ctx.cwd);
  if (!p.branchPreexisted) runGit(['branch', '-D', p.branch], ctx.cwd);
}

/**
 * `fleet start --task "…" [--paths a,b] [--task …]…` — ONE atomic operation:
 * every task goes through the NEW-session gate against the registry AND against
 * each other; any conflict blocks the whole batch with the pairs named, creating
 * nothing. Worktrees are created from the resolved base OID; if worktree k
 * fails, 1..k-1 are removed and NO record is written.
 * @param {object} ctx
 * @param {Array<{task: string, paths: string[]}>} tasks
 */
export function cmdStart(ctx, tasks) {
  for (const t of tasks) {
    const pv = validateClaimPatterns(t.paths);
    if (!pv.ok) throw new ArgvError(`fleet start: task ${JSON.stringify(t.task)}: ${pv.errors.join('; ')}`);
  }
  const facts = gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, prs: false, patches: false, worktrees: true, untracked: false, uncommitted: 'all' });
  // Chips start from the base the overlaps were measured against: the fresher of local and upstream.
  const base = facts.base.measure;
  if (!base.ok) return failed(`cannot resolve the base branch ${ctx.config.baseBranch}: ${base.reason}`);
  const plan = tasks.map((t, i) => {
    const name = chipNameFor(t.task, i);
    const branch = `fleet/${name}`;
    return { ...t, name, branch, dir: path.join(ctx.config.worktreeRoot, 'chips', name), branchPreexisted: headOf(ctx.cwd, `refs/heads/${branch}`).ok };
  });

  const tracked = trackedFilesOf(ctx.cwd);
  const tx = transact(ctx.dir, (t) => {
    // 1. The gate: every task as a NEW session vs the registry and vs the earlier tasks of this batch.
    const batch = []; const blocked = [];
    for (const p of plan) {
      const verdict = decideClaim({
        claim: { id: p.branch, intent: p.task, paths: p.paths, knownOverlaps: [] }, mode: 'new', complete: t.complete, hotFiles: ctx.config.hotFiles ?? [],
        trackedFiles: tracked,
        others: [...othersFor(facts, p.branch, ctx.now, t.sessions), ...batch.map((b) => ({ session: b, live: true, changedFiles: [] }))],
      });
      if (verdict.verdict === 'refused') return { verdict, refusedAll: true };
      if (verdict.verdict === 'blocked') blocked.push({ task: p, conflicts: verdict.conflicts.filter(isBlockingConflict) });
      batch.push({ id: p.branch, intent: p.task, paths: p.paths, state: 'working', knownOverlaps: [] });
    }
    if (blocked.length) return { blocked };

    // 2. Create every worktree; roll ALL back if any fails.
    const made = [];
    try {
      for (const p of plan) {
        fs.mkdirSync(path.dirname(p.dir), { recursive: true });
        const r = runGit(['worktree', 'add', '-b', p.branch, p.dir, base.oid], ctx.cwd);
        if (!r.ok) throw new Error(`worktree for ${JSON.stringify(p.task)} failed: ${r.reason}`);
        made.push(p);
      }
      // 3. One transaction writes every record.
      const stamp = nowIso(ctx);
      const cancel = cancelRepoWorkGone(ctx);
      const records = plan.map((p) => t.writeSession({
        schemaVersion: 1, rev: 1, id: p.branch,
        source: { kind: 'branch', branch: p.branch, repo: null, prNumber: null, headRepo: null, headRef: p.branch, baseRef: ctx.config.baseBranch },
        worktree: p.dir, intent: p.task, paths: p.paths, state: 'working', gen: 1, startOid: base.oid, waitingOn: [], ready: null,
        knownOverlaps: [], leaseExpiresAt: leaseIso(ctx), updatedAt: stamp, createdAt: stamp,
      }));
      return { records, cancel };
    } catch (e) {
      for (const p of [...made].reverse()) removeChip(ctx, p);
      return { failure: e.message };
    }
  });
  if (!tx.ok) return lockFailed();
  const v = tx.value;
  if (v.refusedAll) return refused(`${v.verdict.reason} — nothing was created`, { verdict: 'refused' });
  if (v.blocked) {
    const lines = ['BLOCKED: the batch conflicts — NOTHING was created (no worktrees, no records):'];
    for (const b of v.blocked) for (const c of b.conflicts) lines.push(`  ${JSON.stringify(b.task.task)} vs ${c.with}: ${c.via.join('+')}${c.paths?.length ? ` (${c.paths.slice(0, 2).map(([a, bb]) => `${a} ~ ${bb}`).join(', ')})` : ''}`);
    return { ok: false, code: 'refused', verdict: 'blocked', blocked: v.blocked.map((b) => ({ task: b.task.task, conflicts: b.conflicts })), reason: 'batch conflicts', text: lines.join('\n') };
  }
  if (v.failure) return failed(`${v.failure} — every worktree created by this batch was removed and no record was written`);
  const chips = plan.map((p) => ({ id: p.branch, branch: p.branch, worktree: p.dir, task: p.task, paths: p.paths, startOid: base.oid }));
  const workGoneWarning = cancelFailedLine(v.cancel, { cmd: ctx.cmd, ids: chips.map((c) => c.id) });
  return ok({
    chips, baseOid: base.oid, ...(workGoneWarning ? { workGoneWarning } : {}),
    text: [...chips.map((c) => renderChipPrompt({ branch: c.branch, worktree: c.worktree, task: c.task, paths: c.paths, cmd: ctx.cmd })), ...(workGoneWarning ? [workGoneWarning] : [])].join('\n\n'),
  });
}
