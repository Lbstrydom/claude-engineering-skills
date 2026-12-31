/**
 * @fileoverview The end of a session's life: `release` (retire a claim now,
 * instead of waiting for its lease to lapse) and `archive-check` (what removing
 * a worktree would destroy).
 *
 * `archive-check` is read-only and fails CLOSED: exit 0 only when every probe ran
 * and found nothing at risk; anything at risk is `AT RISK` (exit 3); a probe that
 * could not run makes an otherwise clean answer `UNVERIFIED` (exit 3) — an
 * incomplete inspection is never reported as clean. Sizes are display-only.
 *
 * Plan: docs/plans/fleet-consumer-feedback-oct.md §2.3.
 *
 * @module scripts/lib/fleet/lifecycle
 */
import fs from 'node:fs';
import path from 'node:path';
import { isMatch } from '../glob.mjs';
import { ArgvError } from '../cli-io.mjs';
import { deadlineGit, runGit, listWorktrees } from './git-facts.mjs';
import { listPullRequests } from './gh-facts.mjs';
import { originatedBy, readProposals } from './proposals.mjs';
import { readSessions, transact } from './registry.mjs';
import { buildStatusFrom, gatherFacts } from './facts.mjs';
import { endRepoWorkGone, repairCommand, workGoneLine } from './lease-workgone.mjs';
import { isTerminalState } from './overlap.mjs';
import { STALE_READY_DEFAULT_DAYS, STALE_READY_MAX_DAYS, staleReadyMarks } from './stale-ready.mjs';
import { IGNORED_STATUS_ARGS, STATUS_ARGS, classifyEntries, parsePorcelainZ } from './worktree-status.mjs';
import { currentBranch, lockFailed, nowIso, ok, refused, selfId } from './commands.mjs';

/** Size walk bounds: display only, so over budget is "not measured", never a verdict change. */
export const SIZE_WALK = Object.freeze({ maxFiles: 5_000, deadlineMs: 10_000 });
/** The fixed "what do you still owe?" checklist (participant step 9's report fields). */
export const OWED = Object.freeze([
  'final report: branch, PR numbers, the files you changed, any waitingOn',
  'every deliverable outside git (reports, decks, screenshots) copied somewhere durable',
  'open questions handed to the user, not left in this transcript',
]);

// Path identity follows the platform: case-folded only where the filesystem is case-insensitive.
const IS_WIN = process.platform === 'win32';
const samePath = (a, b) => (IS_WIN ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));

// ── release ─────────────────────────────────────────────────────────────────

/**
 * `fleet release [--id] [--abandoned]` — retire a claim now: the session becomes
 * `done` (or `abandoned`), both existing terminal states, so its paths stop
 * blocking claims and it leaves the landing order. Never refuses on worktree
 * contents (releasing a claim loses nothing); the archive verdict is printed as
 * advice for whoever removes the worktree next.
 */
export function cmdRelease(ctx, flags) {
  if (flags['--stale-ready']) return cmdReleaseStaleReady(ctx, flags);
  if (flags['--apply'] || flags['--days'] !== undefined) throw new ArgvError('fleet release: --apply and --days belong to --stale-ready');
  const id = selfId(ctx, flags);
  const target = flags['--abandoned'] ? 'abandoned' : 'done';
  const evidence = lastLiveMerged(ctx, id);
  const checked = target === 'done' ? checkReady(ctx, id) : null;
  const tx = transact(ctx.dir, (t) => {
    const cur = t.sessions.find((s) => s.id === id);
    if (!cur) return { missing: true };
    // An already-retired session re-runs the follow-on step: that is the repair for a lease step that failed (idempotent).
    if (isTerminalState(cur.state)) return { already: cur, workGone: afterRetire(ctx, t, id, cur.state === 'done' && evidenceHolds(ctx, cur, evidence)) };
    // A ready session is retired only on evidence about THIS record and branch tip: anything newer is refused.
    if (target === 'done' && cur.state === 'ready' && !(checked?.safe && checked.gen === cur.gen && checked.rev === cur.rev && checked.tip === branchTip(ctx, cur))) return { unlanded: true };
    const clear = target === 'done' && evidenceHolds(ctx, cur, evidence);
    const record = retireSession(t, cur, target, ctx);
    return { record, workGone: afterRetire(ctx, t, id, clear) };
  });
  if (!tx.ok) return lockFailed();
  const v = tx.value;
  if (v.missing) return refused(`no session ${id} is registered`);
  if (v.unlanded) {
    return refused(`${id} is ready and not landed: releasing it would drop it from the landing order, and it could not be claimed again beside a session that overlaps it. `
      + `To free the overlap, land it first (\`${ctx.cmd} land --select ${id}\`, then --approve; with no origin remote, merge its branch with git in a clean main folder); after that the other session can claim. `
      + `If you give up this work, or it already landed in a way fleet cannot see, run \`${ctx.cmd} release --id ${id} --abandoned\`.`);
  }
  const session = v.record ?? v.already;
  // An adopted session (`fleet add`) may record no worktree: resolve it from where its branch is checked out, as
  // `status` and `archive-check` do — without this, a dirty worktree read CLEAN here (plan §1c, finding a).
  const resolved = resolveArchiveTarget(ctx, id);
  const arch = archiveReport(ctx, { session, worktree: session.worktree ?? resolved?.worktree ?? null, inventoryError: resolved?.inventoryError ?? null });
  const head = v.already ? `${id} was already ${v.already.state} — nothing changed` : `released: ${id} (${target})`;
  const leaseLine = workGoneLine(v.workGone && evidence && !evidence.ok ? { ...v.workGone, keptReason: evidence.why } : v.workGone, { cmd: ctx.cmd, id });
  return ok({
    id, state: session.state, changed: Boolean(v.record), archive: arch, leaseStep: v.workGone,
    ...(v.workGone?.lease === 'failed' ? { repair: repairCommand(ctx.cmd, id) } : {}),
    text: [head, ...(leaseLine ? [leaseLine] : []), ...renderArchive(arch, { advisory: true })].join('\n'),
  });
}

/**
 * THE one transition that retires a session (`done`/`abandoned`), inside a registry transaction: `fleet release` and the
 * bulk `release --stale-ready` both use it, so neither can skip a follow-on the other has (plan cluster 2, D0).
 * `writeSession` is an immediate atomic write - there is no rollback - so the retirement is durable when this returns.
 */
export function retireSession(t, cur, target, ctx) {
  return t.writeSession({ ...cur, rev: cur.rev + 1, state: target, updatedAt: nowIso(ctx) });
}

/**
 * The follow-on to a retirement, run inside the SAME registry transaction (the lock is still held, so no `claim` can
 * register new work between the count and the lease write): when `id` was the repo's last live session its turn
 * - and, with merged evidence, its CI window - served work that is gone (D1). Never throws, never un-retires.
 * @returns {{lease: string, reason?: string, turnEnded?: boolean, windowsCleared?: number}}
 */
export function afterRetire(ctx, t, id, clearCi, leaseStep = endRepoWorkGone) {
  if (t.sessions.some((s) => s.id !== id && !isTerminalState(s.state))) return { lease: 'n/a' };
  return leaseStep(ctx, { clearCi: clearCi === true });
}

/** The status items the stale-ready scan reads (injectable so a test can supply evidence a hermetic repo cannot). */
const defaultStatusItems = (ctx) => buildStatusFrom(gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, cmd: ctx.cmd })).items;

/**
 * `fleet release --stale-ready [--days N] [--apply]` (plan cluster 2, D3). Lists the sessions whose ready mark is dead:
 * `landed` (merged evidence covers the exact tip: retired `done`) and `aged` (an old mark whose head moved: ONLY the mark
 * is invalidated - `working`, `ready: null` - never the session). Dry run unless `--apply`; `--apply` re-gathers facts
 * and acts only on an item whose identity AND class are unchanged, re-checking the record and the branch tip under the lock.
 */
export function cmdReleaseStaleReady(ctx, flags, { items = defaultStatusItems } = {}) {
  if (flags['--id'] !== undefined || flags['--abandoned']) throw new ArgvError('fleet release --stale-ready: it takes no --id or --abandoned (it finds the sessions itself)');
  const raw = flags['--days'];
  const days = raw === undefined ? STALE_READY_DEFAULT_DAYS : (/^[0-9]+$/.test(String(raw)) ? Number(raw) : NaN);
  if (!Number.isInteger(days) || days < 1 || days > STALE_READY_MAX_DAYS) throw new ArgvError(`fleet release --stale-ready: --days must be a whole number from 1 to ${STALE_READY_MAX_DAYS} (got ${JSON.stringify(raw)})`);
  const gather = () => staleReadyMarks(items(ctx), { now: ctx.now, days });
  const listed = gather();
  const all = [...listed.landed, ...listed.aged];
  const lines = [`stale ready marks (aged at ${days}+ days): ${listed.landed.length} landed, ${listed.aged.length} aged, ${listed.skipped.length} not judged`,
    ...listed.landed.map((i) => `  landed  ${i.id}  (merged${i.pr ? ` via #${i.pr}` : ''}) → retire as done`),
    ...listed.aged.map((i) => `  aged    ${i.id}  (mark ${i.ageDays}d old, head moved) → invalidate the mark only`),
    ...listed.skipped.map((s) => `  skipped ${s.id}: ${s.reason}`)];
  if (!flags['--apply']) {
    return ok({ dryRun: true, days, ...listed, text: [...lines, ...(all.length ? ['', `to apply: ${ctx.cmd} release --stale-ready --days ${days} --apply  (it re-reads the evidence first and acts only on an item still in the same class and unchanged — a new or changed one waits for a new preview)`] : [])].join('\n') });
  }
  const fresh = gather();
  const stillSame = (it) => [...fresh.landed, ...fresh.aged].some((f) => f.id === it.id && f.class === it.class && f.gen === it.gen && f.rev === it.rev && f.readyOid === it.readyOid && f.tip === it.tip);
  const results = [];
  for (const it of all) {
    const res = { id: it.id, class: it.class, retirement: 'skipped', lease: 'n/a' };
    results.push(res);
    if (!stillSame(it)) { res.reason = 'class-changed: its evidence or record moved since the listing — preview again'; continue; }
    let tx;
    try {
      tx = transact(ctx.dir, (t) => {
      const cur = t.sessions.find((s) => s.id === it.id);
      if (!cur || cur.state !== 'ready') return { skip: 'it is no longer ready' };
      if (cur.gen !== it.gen || cur.rev !== it.rev || cur.ready?.oid !== it.readyOid) return { skip: 'its record moved' };
      const branch = cur.source?.branch;
      const tip = cur.source?.kind === 'branch' && branch ? runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], ctx.cwd) : null;
      if (!tip?.ok) return { skip: 'its branch tip could not be re-read locally (a PR-sourced session is not verified here)' };
      if (!it.tip || tip.stdout.trim() !== it.tip) return { skip: 'its branch tip is not the one judged (it moved)' };
      if (it.class === 'landed') {
        retireSession(t, cur, 'done', ctx);
        return { retired: true, workGone: afterRetire(ctx, t, it.id, true) };
      }
      t.writeSession({ ...cur, rev: cur.rev + 1, state: 'working', ready: null, updatedAt: nowIso(ctx) });
      return { invalidated: true };
      });
    } catch (e) {
      // A write failure after earlier items committed: report this item as failed and carry on; the committed ones stand, and a re-run re-lists only what is still stale.
      res.retirement = 'failed'; res.reason = `registry write failed (${e.message})`; continue;
    }
    if (!tx.ok) { res.retirement = 'failed'; res.reason = 'registry lock contention'; continue; }
    const v = tx.value;
    if (v.skip) { res.reason = v.skip; continue; }
    res.retirement = v.retired ? 'retired' : 'invalidated';
    if (v.workGone) {
      res.lease = v.workGone.lease;
      if (v.workGone.reason) res.reason = v.workGone.reason;
      if (v.workGone.lease === 'failed') res.repair = repairCommand(ctx.cmd, it.id);
    }
  }
  const out = [...lines, '', ...results.map((r) => `  ${r.id}: ${r.retirement}${r.reason ? ` (${r.reason})` : ''}${r.lease && r.lease !== 'n/a' ? `; lease ${r.lease}` : ''}${r.repair ? ` — repair: ${r.repair}` : ''}`)];
  const payload = { applied: true, days, ...listed, results, text: out.join('\n') };
  return results.some((r) => r.retirement === 'failed') ? refused('some stale ready marks could not be changed', payload) : ok(payload);
}

/**
 * Pre-lock merged evidence for `fleet release`, BOUND to the exact session it describes (generation, revision, branch tip):
 * only when `id` is the repo's last live session (the one case the lease step can clear a CI window) is the slow `gh`/git
 * read made; anything unmerged or unreadable is `{ok:false, why}` (windows stay and the release SAYS so, only the turn ends); `null` means
 * not the last live session (nothing to say). `evidenceHolds` re-validates the binding
 * inside the registry transaction, so evidence about an older record or tip is never applied to a newer one.
 * @returns {{ok: true, gen: number, rev: number, tip: string}|{ok: false, why: string}|null}
 */
function lastLiveMerged(ctx, id) {
  try {
    const { sessions } = readSessions(ctx.dir);
    if (sessions.some((s) => s.id !== id && !isTerminalState(s.state))) return null;
    const item = buildStatusFrom(gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, cmd: ctx.cmd })).items.find((i) => i.id === id);
    const mine = sessions.find((s) => s.id === id);
    if (!item || !mine) return { ok: false, why: 'the session is not in the status read' };
    if (item.merged?.known !== true) return { ok: false, why: `merged evidence unreadable${item.merged?.reason ? ` (${item.merged.reason})` : ''}` };
    if (item.merged.merged !== true) return { ok: false, why: item.merged.merged === 'partially' ? 'the branch has commits after its merge' : 'the work is not merged' };
    if (!item.oid) return { ok: false, why: 'its branch tip is not readable (the branch may already be deleted)' };
    return { ok: true, gen: mine.gen, rev: mine.rev, tip: item.oid };
  } catch (e) { return { ok: false, why: `merged evidence could not be read (${e.message})` }; }
}

/** The local branch tip; `null` when there is no such branch, `undefined` when git could not answer. */
const branchTip = (ctx, session) => {
  const branch = session.source?.kind === 'branch' ? session.source.branch : null;
  if (!branch) return null;
  const refs = runGit(['for-each-ref', '--format=%(refname) %(objectname)', `refs/heads/${branch}`], ctx.cwd);
  if (!refs.ok) return undefined;
  return refs.stdout.split('\n').map((l) => l.trim().split(' ')).find(([ref]) => ref === `refs/heads/${branch}`)?.[1] ?? null;
};

/**
 * May `release` retire this ready session? Releasing marks it done and takes it out of the landing order, so an existing
 * branch must be known to have nothing left to land. No local branch (PR session, or deleted) has nothing to protect.
 * @returns {{safe: boolean, gen: number, rev: number, tip: string|null}}
 */
export function releaseSafety(session, item, tip) {
  const safe = tip === null || (tip !== undefined && (item?.ahead === 0 || item?.merged?.merged === true));
  return { safe, gen: session.gen, rev: session.rev, tip };
}

function checkReady(ctx, id) {
  const mine = readSessions(ctx.dir).sessions.find((s) => s.id === id);
  if (mine?.state !== 'ready') return null;
  const tip = branchTip(ctx, mine);
  const item = buildStatusFrom(gatherFacts({ cwd: ctx.cwd, config: ctx.config, now: ctx.now, env: ctx.env, cmd: ctx.cmd })).items.find((i) => i.id === id);
  return releaseSafety(mine, item, tip);
}

/** Does pre-lock merged evidence still describe THIS record and the branch tip as it is now (read locally, under the lock)? */
export function evidenceHolds(ctx, cur, evidence) {
  if (!evidence?.ok || cur.gen !== evidence.gen || cur.rev !== evidence.rev) return false;
  const branch = cur.source?.kind === 'branch' ? cur.source.branch : null;
  if (!branch) return false;
  const tip = runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], ctx.cwd);
  return tip.ok && tip.stdout.trim() === evidence.tip;
}

// ── archive-check ───────────────────────────────────────────────────────────

/**
 * Resolve the target of `archive-check`: a session id, a branch, or a worktree
 * path — in that order. Returns what is known: session, branch, worktree path.
 */
export function resolveArchiveTarget(ctx, spec) {
  const sessions = readSessions(ctx.dir).sessions;
  const wts = listWorktrees(ctx.cwd);
  const worktrees = wts.queried ? wts.worktrees.filter((w) => !w.bare) : [];
  // A failed inventory is carried to the report: "no worktree found" must never read as "nothing to lose".
  const inventory = wts.queried ? {} : { inventoryError: `worktree list failed: ${wts.reason}` };
  const bySession = sessions.find((s) => s.id === spec);
  if (bySession) return { session: bySession, branch: bySession.source?.branch ?? null, worktree: bySession.worktree ?? worktrees.find((w) => w.branch === bySession.source?.branch)?.path ?? null, ...inventory };
  const byBranch = worktrees.find((w) => w.branch === spec);
  if (byBranch) return { session: sessions.find((s) => s.source?.branch === spec) ?? null, branch: spec, worktree: byBranch.path };
  const byPath = worktrees.find((w) => samePath(w.path, spec));
  if (byPath) return { session: sessions.find((s) => s.source?.branch === byPath.branch) ?? null, branch: byPath.branch ?? null, worktree: byPath.path };
  if (runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${spec}^{commit}`], ctx.cwd).ok) return { session: null, branch: spec, worktree: null, ...inventory };
  if (!wts.queried && fs.existsSync(spec)) return { session: null, branch: null, worktree: path.resolve(spec), ...inventory };
  return null;
}

/** A size-walk budget shared across one report, so N paths cannot cost N budgets. */
export function sizeBudget({ bounds = SIZE_WALK, clock = Date.now } = {}) {
  return { files: 0, start: clock(), clock, bounds };
}

/**
 * Bounded size of a path (file or tree), drawing on `budget` (one report-wide
 * budget). `{bytes, complete}`; incomplete = the budget ran out or a read failed.
 */
export function measureSize(abs, { budget = sizeBudget() } = {}) {
  let bytes = 0; let complete = true;
  const walk = (p) => {
    if (!complete) return;
    if (budget.files >= budget.bounds.maxFiles || budget.clock() - budget.start > budget.bounds.deadlineMs) { complete = false; return; }
    let st;
    try { st = fs.lstatSync(p); } catch { complete = false; return; }
    if (st.isDirectory()) {
      let names;
      try { names = fs.readdirSync(p); } catch { complete = false; return; }
      for (const n of names) walk(path.join(p, n));
    } else { budget.files += 1; bytes += st.size; }
  };
  walk(abs);
  return { bytes, complete };
}

/**
 * Is an ignored entry covered by `archiveIgnore`? A FILE matches a pattern as
 * usual. A DIRECTORY entry (`dist/`, collapsed by git) is excluded only by a
 * pattern that covers everything under it — `<prefix>/**` whose prefix matches
 * the directory — never by a pattern that merely matches some imagined child.
 */
export function isIgnoredByConfig(p, patterns) {
  // `p` comes from git porcelain, which always separates with "/": a backslash is a literal filename
  // character on POSIX and must never be read as a separator.
  const isDir = /\/$/.test(String(p));
  const bare = String(p).replace(/\/+$/, '');
  if (!isDir) return isMatch(bare, patterns, { dot: true });
  // A directory at OR BELOW the prefix is covered in full (`.claude/**` covers `.claude/` and `.claude/tmp/`); a directory
  // ABOVE it (`a/` for `a/b/**`) is not, since git collapsed it over files the pattern does not name.
  return patterns.some((pat) => pat.endsWith('/**') && (isMatch(bare, pat.slice(0, -3), { dot: true }) || isMatch(bare, pat, { dot: true })));
}

/**
 * The gitignored paths in `worktree` that `patterns` (archiveIgnore) do not cover: the ONE ignored-files probe behind
 * `archive-check` and the unregistered-work scan on the handover path, so the two cannot count differently. A call
 * that failed is `{ok:false}`, never an empty list.
 * @param {(args: string[], cwd: string, opts?: object) => {ok: boolean, stdout: string, reason?: string}} git
 * @returns {{ok: true, ignored: string[]} | {ok: false, reason: string}}
 */
export function listIgnored(git, worktree, patterns, timeoutMs) {
  const r = git(IGNORED_STATUS_ARGS, worktree, { timeoutMs });
  if (!r.ok) return { ok: false, reason: r.reason ?? 'git status --ignored failed' };
  // A wholly-ignored directory arrives as ONE collapsed entry and is judged as one: covered only by a `<prefix>/**` pattern
  // that covers everything under it (see `isIgnoredByConfig`). It is deliberately NOT looked into: a listing of its contents
  // cannot prove it is complete (an unreadable subdirectory is a warning on exit 0), so the safe answer for an entry no pattern
  // fully covers is to keep it, and a repo that treats such a directory as regenerable declares it.
  return { ok: true, ignored: classifyEntries(parsePorcelainZ(r.stdout)).ignored.filter((p) => !isIgnoredByConfig(p, patterns)) };
}

/**
 * Everything removing `worktree` (and deleting `branch`) would lose, plus the
 * reminders. Pure over its probes; `git` injectable for tests.
 *
 * Light mode (the unregistered-work scan): `scanIgnored:false` skips the `--ignored` status call and the
 * size walk — the measured cost (plan M2), and a result that scan never used. `probeTimeoutMs` caps the
 * status and `ls-files` calls (30 s, as before); with `deadlineAt` EVERY call gets `min(cap, deadlineAt -
 * clock())` and one that would start past the deadline is not made but recorded as unverified. Without a
 * deadline the remaining calls keep `runGit`'s own default, so existing callers are unchanged.
 * `extras:false` (the handover claim check) keeps every risk probe and skips what it drops: the PR query, the size
 * walk, the stash list and the proposals. `probeFailed` says a git call got no answer (failed, or not made).
 * @returns {{verdict: 'CLEAN'|'AT RISK'|'UNVERIFIED', target: object, risks: object, unverified: string[], probeFailed: boolean, pr: object|null,
 *   waitingOn: object[], sizes: object, stashes: number|null, owed: readonly string[]}}
 */
export function archiveReport(ctx, { session = null, branch = session?.source?.branch ?? null, worktree = session?.worktree ?? null, inventoryError = null, git: rawGit = runGit,
  scanIgnored = true, probeTimeoutMs = 30_000, deadlineAt = null, clock = Date.now, extras = true, deadlineRemedy = null } = {}) {
  const unverified = inventoryError ? [inventoryError] : [];
  // Every call goes through one budget: clipped to the deadline, or not made (and said so) once it passed.
  const clipped = deadlineAt === null ? rawGit : deadlineGit(rawGit, { deadlineAt, clock, cap: probeTimeoutMs, remedy: deadlineRemedy });
  let probeFailed = false;
  const git = (args, cwd, opts) => {
    const r = clipped(args, cwd, opts);
    // "unknown revision" is an answer (the ref is gone, so it holds nothing), not a probe that failed.
    if (!r.ok && !/unknown revision|bad revision/.test(r.reason ?? '')) probeFailed = true;
    return r;
  };
  const full = scanIgnored && extras;
  const risks = { staged: [], unstaged: [], untracked: [], ignored: [], unpushed: [] };
  const sizes = {};
  // Config loads lazily and may be malformed. `release` calls this AFTER its state change has committed, so an
  // unreadable config is said, never thrown: with no archiveIgnore, every ignored file counts as a risk.
  let ignore = [];
  try { ignore = ctx.config?.archiveIgnore ?? []; } catch (e) { unverified.push(`archiveIgnore not read (${e.message}); every ignored file is listed`); }
  const budget = sizeBudget();
  // Commits nothing else holds may sit on the recorded branch AND on whatever the worktree has checked
  // out now (it may have switched since registration): both are probed.
  const headRefs = branch ? [`refs/heads/${branch}`] : [];
  if (worktree && fs.existsSync(worktree)) {
    const main = git(STATUS_ARGS, worktree, { timeoutMs: probeTimeoutMs });
    if (!main.ok) unverified.push(`git status failed: ${main.reason}`);
    else {
      const c = classifyEntries(parsePorcelainZ(main.stdout));
      Object.assign(risks, { staged: c.staged, unstaged: c.unstaged, untracked: c.untracked });
    }
    // Ignored entries come from a SECOND call that collapses ignored directories (node_modules/ is one
    // line, not 100k), so the probe stays bounded.
    if (scanIgnored) {
      const ign = listIgnored(git, worktree, ignore, probeTimeoutMs);
      if (!ign.ok) unverified.push(`git status --ignored failed: ${ign.reason}`);
      else risks.ignored = ign.ignored;
    }
    // Index flags hide edits from `git status`: skip-worktree (S) and assume-unchanged (lowercase tag).
    const lsv = git(['ls-files', '-v', '-z'], worktree, { timeoutMs: probeTimeoutMs });
    if (!lsv.ok) unverified.push(`git ls-files -v failed: ${lsv.reason}`);
    else {
      const hidden = lsv.stdout.split('\0').filter((r) => r.length > 2 && (r[0] === 'S' || /^[a-z]$/.test(r[0]))).map((r) => r.slice(2));
      if (hidden.length) unverified.push(`${hidden.length} file(s) are skip-worktree or assume-unchanged, so git status cannot see edits to them (${hidden.slice(0, 3).join(', ')}${hidden.length > 3 ? ', …' : ''})`);
    }
    if (full) for (const p of [...risks.untracked, ...risks.ignored]) sizes[p] = measureSize(path.join(worktree, p), { budget });
    // The worktree's ACTUAL HEAD (detached, or a branch other than the one recorded).
    const h = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], worktree);
    if (h.ok) headRefs.push(h.stdout.trim()); else unverified.push(`cannot resolve HEAD of ${worktree}: ${h.reason ?? 'unborn'}`);
  } else if (worktree) {
    unverified.push(`worktree ${worktree} does not exist`);
  }
  if (headRefs.length) {
    const rl = git(['rev-list', '--max-count=50', ...headRefs, '--not', '--remotes'], ctx.cwd);
    if (!rl.ok) unverified.push(`cannot list unpushed commits of ${branch ?? headRefs[0]}: ${rl.reason}`);
    else risks.unpushed = rl.stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  }
  // The stash list is repo-wide and only a reminder: the light scan (one report per worktree) does not ask it.
  const st = full ? git(['stash', 'list'], ctx.cwd) : { ok: false };
  const stashes = st.ok ? st.stdout.split('\n').filter(Boolean).length : null;
  let pr = null;
  if (branch && extras) {
    const prs = listPullRequests(ctx.cwd, { env: ctx.env });
    pr = prs.queried ? prs.prs.find((p) => p.headRef === branch && !p.isCrossRepository) ?? null : { unknown: prs.reason };
  }
  // A READY member whose PR is still open (docs/plans/coordinator-aggregate-ship.md section 2.2): a coordinator's re-check of a shipped head
  // re-check reads this worktree's gitignored `.audit/` markers, and archiving destroys them, so the member would then wait
  // for the user's /ship-checked. Not a loss of commits (the unpushed probe above covers those): a reason the verdict is not CLEAN.
  const owedEvidence = shipEvidenceOwed(session, pr);
  if (owedEvidence) unverified.push(owedEvidence);
  const atRisk = Object.values(risks).some((l) => l.length);
  const verdict = atRisk ? 'AT RISK' : unverified.length ? 'UNVERIFIED' : 'CLEAN';
  // Proposals this session recorded and nobody has triaged yet. They live in the git common dir, so removing the
  // worktree loses none of them: this is a reminder of what is still owed, and it never changes the verdict.
  const proposals = full && ctx.dir ? proposalsOwed(ctx.dir, session?.id ?? branch) : null;
  return { verdict, target: { session: session?.id ?? null, branch, worktree }, risks, unverified, probeFailed, pr, waitingOn: session?.waitingOn ?? [], sizes, stashes, owed: OWED, proposals };
}

/**
 * Why a READY member with an open PR must not be archived yet, or null (docs/plans/coordinator-aggregate-ship.md section 2.2).
 * Pure. A coordinator's re-check of a shipped head (`ship-commit.mjs --check-shipped-head`) reads this worktree's gitignored `.audit/` markers, and archiving destroys
 * them, so the member would then wait for the user's `/ship-checked`. A PR whose state could not be queried (`pr.unknown`) is UNCERTAIN, and
 * a ready member under uncertainty is not clear to archive either.
 * @param {{ready?: object|null}|null} session
 * @param {{number?: number, unknown?: string}|null} pr
 */
export function shipEvidenceOwed(session, pr) {
  if (!session?.ready || !pr) return null;
  if (pr.unknown) return `the PR state could not be queried (${pr.unknown}), so whether this ready member's local .audit/ evidence is still owed to a coordinator's re-check of a shipped head is unknown: do not archive until it is`;
  return `PR #${pr.number} is ready but unmerged: this worktree's local .audit/ gate-evidence and final-review markers are what a coordinator's re-check of a shipped head reads, and archiving destroys them — archive after the PR merges`;
}

/** The pending proposals `id` originated, from the shared store. An unreadable store is said, never "none". */
function proposalsOwed(dir, id) {
  if (!id) return { state: 'unverifiable', reason: 'this target has no session id or branch to attribute proposals to' };
  try {
    const read = readProposals(dir);
    if (read.unmeasured) return { state: 'unmeasured', reason: read.reason };
    return { state: 'ok', complete: read.complete, truncated: read.truncated, unreadable: read.unreadable.length + read.unsupported.length, open: originatedBy(read.records, id).map((p) => ({ id: p.id, what: p.what })) };
  } catch (e) { return { state: 'unmeasured', reason: e.message }; }
}

const kb = (b) => `${Math.max(1, Math.round(b / 1024))} KB`;

/** Text lines for an archive report. `minKb` only shortens the listing; every path counted in the verdict. */
export function renderArchive(r, { minKb = 256, advisory = false } = {}) {
  const L = [`${advisory ? 'archive-check (advisory): ' : ''}${r.verdict}${r.target.worktree ? ` — worktree ${r.target.worktree}` : ''}${r.target.branch ? ` · branch ${r.target.branch}` : ''}`];
  const show = (label, list, withSize = false) => {
    if (!list.length) return;
    // A short list is shown whole; a long one is trimmed to the large entries (the verdict counts them all).
    const shown = withSize && list.length > 5 ? list.filter((p) => !r.sizes[p]?.complete || r.sizes[p].bytes >= minKb * 1024) : list;
    L.push(`  ${label} (${list.length}):`);
    for (const p of shown.slice(0, 20)) {
      const sz = withSize ? (r.sizes[p]?.complete ? ` — ${kb(r.sizes[p].bytes)}` : ' — size not measured') : '';
      L.push(`    ${p}${sz}`);
    }
    const hidden = list.length - Math.min(shown.length, 20);
    if (hidden > 0) L.push(`    +${hidden} more${withSize ? ` (smaller than ${minKb} KB or past the first 20)` : ''}`);
  };
  show('staged changes', r.risks.staged);
  show('unstaged changes to tracked files', r.risks.unstaged);
  show('untracked files', r.risks.untracked, true);
  show('gitignored files (not in archiveIgnore)', r.risks.ignored, true);
  if (r.risks.unpushed.length) L.push(`  unpushed commits: ${r.risks.unpushed.length}${r.risks.unpushed.length >= 50 ? '+' : ''} (${r.risks.unpushed.slice(0, 3).map((o) => o.slice(0, 12)).join(', ')}${r.risks.unpushed.length > 3 ? ', …' : ''})`);
  for (const u of r.unverified) L.push(`  NOT VERIFIED: ${u}`);
  if (r.proposals?.state === 'ok' && r.proposals.open.length) {
    const lb = r.proposals.complete ? '' : '≥';
    L.push(`  open proposals you originated (${lb}${r.proposals.open.length} awaiting an outcome; they are kept in the git common dir, not lost with this worktree):`);
    for (const p of r.proposals.open.slice(0, 10)) L.push(`    ${p.id}  ${p.what}`);
    if (r.proposals.open.length > 10) L.push(`    +${r.proposals.open.length - 10} more`);
  }
  if (r.proposals?.state === 'ok' && !r.proposals.complete) {
    const why = [r.proposals.truncated ? 'the read was truncated at its limit' : null, r.proposals.unreadable ? `${r.proposals.unreadable} record(s) unreadable` : null].filter(Boolean).join(' and ');
    L.push(`  proposals: ${why || 'the read was incomplete'}, so attribution may be incomplete (fleet proposals names them)`);
  }
  if (r.proposals && r.proposals.state !== 'ok') L.push(`  proposals: unmeasured (${r.proposals.reason})`);
  if (r.pr?.unknown) L.push(`  open PR: not queried (${r.pr.unknown})`);
  else if (r.pr) L.push(`  open PR: #${r.pr.number}${r.pr.isDraft ? ' (draft)' : ''}`);
  for (const w of r.waitingOn) L.push(`  waiting on ${w.kind}:${w.ref}${w.note ? ` — ${w.note}` : ''}`);
  if (r.stashes) L.push(`  reminder: ${r.stashes} stash entr${r.stashes === 1 ? 'y' : 'ies'} in this repo (stashes are shared across worktrees; not part of the verdict)`);
  L.push('  what do you still owe?', ...r.owed.map((o) => `    - ${o}`));
  return L;
}

/** `fleet archive-check [<id|branch|path>] [--min-kb N]` — read-only. */
export function cmdArchiveCheck(ctx, flags, positionals) {
  const spec = positionals[0] ?? flags['--id'] ?? currentBranch(ctx.cwd);
  if (!spec) throw new ArgvError('fleet archive-check: name a session, branch or worktree path (HEAD is detached)');
  const minKb = flags['--min-kb'] === undefined ? 256 : Number(flags['--min-kb']);
  if (!Number.isInteger(minKb) || minKb < 0) throw new ArgvError(`fleet archive-check: --min-kb must be a whole number of KB (got ${JSON.stringify(flags['--min-kb'])})`);
  const target = resolveArchiveTarget(ctx, spec);
  if (!target) return refused(`no session, branch or worktree matches ${JSON.stringify(spec)}`);
  const r = archiveReport(ctx, target);
  const text = renderArchive(r, { minKb }).join('\n');
  return r.verdict === 'CLEAN' ? ok({ archive: r, text }) : { ok: false, code: 'refused', reason: r.verdict, archive: r, text };
}
