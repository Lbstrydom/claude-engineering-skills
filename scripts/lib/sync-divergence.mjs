/**
 * @fileoverview Consumer-divergence classifier for the sync — the missing half
 * of the ownership model.
 *
 * ## The defect class this closes
 *
 * `sync-to-repos.mjs` asks exactly one ownership question: *did a previous sync
 * write this destination?* A yes (an entry in the consumer's
 * `scripts/.sync-manifest.json`) has always licensed an UNCONDITIONAL
 * overwrite. It never asked the second question — *has the consumer changed it
 * since?* — so a consumer's deliberate, reviewed, MERGED divergence is reverted
 * silently, and the manifest that proves the sync did it is gitignored.
 *
 * Observed 2026-08-29 (upstream report `5b1a121e`, filed from `storyline`): a
 * sync at `14:11:25Z` reverted four separate pieces of already-merged work,
 * including a `.vscode/mcp.json` that went from pinned local paths to
 * `npx -y …@latest`. Only two of the four had consumer-side gates; the rest
 * would have been re-enshrined by any later `git commit -a`.
 *
 * ## Why the manifest is the right base
 *
 * The manifest already records the sha256 of what the LAST sync wrote to each
 * destination. That makes a three-way comparison free, with no new state:
 *
 *   base   = manifest[dst]  — what we wrote last time
 *   theirs = bytes on disk  — what is there now
 *   ours   = outbound bytes — what we would write now
 *
 * `theirs === base` means the consumer has not touched it, so an overwrite
 * destroys nothing no matter how far `ours` has moved. `theirs !== base` is the
 * consumer's own change, and that is the only case worth stopping for. Deriving
 * the signal this way is what keeps the gate from firing on every ordinary
 * upstream update — the failure mode that gets a gate `--force`d into
 * irrelevance.
 *
 * ## Why tracked-ness decides the severity
 *
 * A diverged destination under the gitignored tooling dir is a hand-edit of an
 * upstream-owned file: a governance violation the banner already forbids, whose
 * sanctioned remedy IS the re-sync. Warning is right there. A diverged TRACKED
 * file is the opposite — it is content the consumer's own history vouches for,
 * and there is no way to recover it after the write except from git. So the
 * split is `tracked ⇒ refuse`, `untracked ⇒ warn`, and it is derived from the
 * consumer's index, never from a path list that would drift from it.
 *
 * PURE decisions here; the one impure git adapter is `readVcsState`, isolated
 * so the decision table is testable without a git fixture (same split as
 * `lib/upstream/commands.mjs`).
 *
 * @module scripts/lib/sync-divergence
 */

import { sanitizeGitEnv } from './git-env-sanitize.mjs';
import { spawnSync } from './child-process.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

import { LAYOUT_CONSTANTS } from './sync-path-map.mjs';
import { shellQuoteSingle } from './shell-quote.mjs';
import { canonicalizeEol } from './file-io.mjs';

/**
 * The sync's OWN bookkeeping destinations, which are exempt from the
 * divergence gate and from the receipt's touched-file lists.
 *
 * Each carries a timestamp or a HEAD sha, so each differs on EVERY run by
 * construction — `scripts/.sync-manifest.json` is a synced asset AND a
 * per-run artifact at once. Gating on them would print "overwrote consumer
 * content" on every sync of every consumer, and a warning that fires when
 * nothing is wrong is a warning nobody reads: it would destroy the signal this
 * whole mechanism exists to create, on its first day. Listing them here, rather
 * than pattern-matching "looks volatile", keeps the exemption a closed set
 * somebody has to widen deliberately.
 */
export const SYNC_BOOKKEEPING_DESTS = Object.freeze(new Set([
  LAYOUT_CONSTANTS.MANIFEST_PATH,
  LAYOUT_CONSTANTS.IN_PROGRESS_JOURNAL,
  LAYOUT_CONSTANTS.OWNERSHIP_WATERMARK,
]));

/**
 * Is this destination the sync's own bookkeeping rather than bundle content?
 *
 * @param {string} destRel
 * @returns {boolean}
 */
export function isSyncBookkeeping(destRel) {
  return SYNC_BOOKKEEPING_DESTS.has(String(destRel || '').replace(/\\/g, '/'));
}

/**
 * Are two byte sequences the same content apart from CRLF-vs-LF?
 *
 * ## Why the divergence question must ask this
 *
 * The sync copies WORKING-TREE bytes, and two checkouts of the same commit do
 * not agree on line endings. Measured 2026-08-30 on
 * `.claude/hooks/bash-grep-nudge.mjs`, one commit, four trees:
 *
 * | tree                                   | bytes | CR |
 * |----------------------------------------|-------|----|
 * | this repo's linked worktree            |  2222 | 67 |
 * | this repo's main checkout              |  2155 |  0 |
 * | `wine-cellar-app` (synced from main)   |  2155 |  0 |
 * | `storyline` (synced from the worktree) |  2222 | 67 |
 *
 * `.gitattributes` already pins `* text=auto eol=lf`, and git calls the CRLF
 * copy **CLEAN** — that is the documented behaviour, not a misconfiguration.
 * So whichever checkout last synced a consumer decides that consumer's line
 * endings, and the next sync from the OTHER checkout sees a different sha and
 * concludes the consumer edited the file.
 *
 * That is precisely the AGENTS.md rule — *"the tell is a diff where git says
 * clean and your tool says changed: git is right, the tool is comparing the
 * wrong thing"* — and here it had teeth: the four hooks it hit are TRACKED in
 * the consumer, so the classifier fails closed to REFUSE, every sync to that
 * consumer exits 1, and the refusal carries the stale base forward so the
 * state is self-perpetuating. Four files blocked a whole consumer's bundle for
 * a difference no human made.
 *
 * ## Why NOT to canonicalise everywhere
 *
 * The manifest keeps hashing the exact bytes on disk, deliberately: there the
 * hash IS a transfer-integrity contract (`sync-isolation-verify` gate 2B), and
 * AGENTS.md is explicit that EOL folding does not belong where the exact bytes
 * are the contract. This fold applies to ONE question — *did the consumer
 * change this content?* — where a line ending introduced by a different
 * checkout is not an answer of "yes".
 *
 * ## Where the sync asks it (moved from sync-to-repos.mjs, which is size-ratcheted)
 *
 * The write loop asks it, rather than `classifyAgainstBase`, deliberately: the
 * manifest must keep hashing exact disk bytes, because there the hash is
 * a transfer-integrity contract (`sync-isolation-verify` gate 2B). This
 * folds EOL for one question only — is this difference the consumer's
 * doing? — and a file that reaches this branch gets its manifest entry
 * refreshed from the bytes on disk after the loop, which is what lets a
 * consumer stuck in the refusal loop settle instead of diverging for ever.
 *
 * REPAIRED, not skipped. `outContent` is now folded to LF at the read
 * site, so the two sides can only differ here when the DESTINATION holds
 * CRLF — content a pre-fold sync wrote, contradicting the `eol=lf` pin
 * that same run put in the consumer's `.gitattributes`. Skipping left
 * that permanent: the bytes never changed again, so the file stayed a
 * phantom-dirty ` M` with an empty diff, and it was twice mistaken for a
 * partially-applied sync. Rewriting converges in ONE run and is safe to
 * take before the divergence gate precisely because the content is
 * identical modulo line endings — by definition not consumer content, so
 * there is nothing a rewrite can destroy.
 *
 * ## Binary is excluded, and fails closed
 *
 * A NUL byte means the exact bytes are the contract, so binaries compare
 * strictly. Folding there could call two genuinely different files equal —
 * `0x0D 0x0A` is ordinary data in a binary, not a line ending.
 *
 * PURE. Accepts Buffers or strings.
 *
 * @param {Buffer|string} a
 * @param {Buffer|string} b
 * @returns {boolean}
 */
export function eolInsensitiveEqual(a, b) {
  const ba = Buffer.isBuffer(a) ? a : Buffer.from(String(a ?? ''), 'utf-8');
  const bb = Buffer.isBuffer(b) ? b : Buffer.from(String(b ?? ''), 'utf-8');
  if (ba.equals(bb)) return true;
  // `includes(0)` on a Buffer searches for the BYTE 0x00 — the standard
  // is-this-text test, and the same NUL-makes-it-binary rule git applies.
  if (ba.includes(0) || bb.includes(0)) return false;
  return canonicalizeEol(ba).equals(canonicalizeEol(bb));
}

/** How on-disk content relates to the base the last sync recorded. */
export const BASE_STATE = Object.freeze({
  /** No manifest entry — first sync, or the ownership record regressed. */
  NO_BASE: 'no-base',
  /** On disk exactly as we last wrote it. Overwriting destroys nothing. */
  PRISTINE: 'pristine',
  /** Changed since our last write. This is consumer content. */
  DIVERGED: 'diverged',
});

/** What the sync should do with one intended write. */
export const ACTION = Object.freeze({
  /** Write it. */
  WRITE: 'write',
  /** Write it, but say out loud that consumer content was replaced. */
  WRITE_LOUD: 'write-loud',
  /** Do not write: a `.sync-overrides.json` entry claims this path. */
  HOLD: 'hold',
  /** Do not write, and fail the target: this would revert consumer work. */
  REFUSE: 'refuse',
});

/**
 * Compare on-disk bytes to the base the last sync recorded.
 *
 * PURE. Hashes are compared as strings; the `sha256:` prefix the manifest uses
 * is tolerated on either side so callers need not normalise. A missing or
 * unparseable base is `NO_BASE`, never `PRISTINE` — absence of a record must
 * never read as "unchanged", which is the same fail-closed rule
 * `readBundleStamp` applies to `sourceDirty`.
 *
 * @param {{baseHash: string|null|undefined, diskHash: string|null|undefined}} input
 * @returns {'no-base'|'pristine'|'diverged'}
 */
export function classifyAgainstBase({ baseHash, diskHash }) {
  const strip = (h) => (typeof h === 'string' ? h.replace(/^sha256:/, '') : null);
  const base = strip(baseHash);
  const disk = strip(diskHash);
  if (!base) return BASE_STATE.NO_BASE;
  if (!disk) return BASE_STATE.NO_BASE;
  return base === disk ? BASE_STATE.PRISTINE : BASE_STATE.DIVERGED;
}

/**
 * Has upstream moved past a HELD path, and against what did we ask?
 *
 * ## The defect this closes
 *
 * An override freezes a path. `sync-receipt.mjs` states the companion
 * requirement outright — *"it must not also freeze the consumer's knowledge
 * that upstream has since changed it"* — and the implementation satisfied it
 * for exactly one run.
 *
 * The question was asked of the PREVIOUS RECEIPT's recorded hash, and every
 * sync rewrites that record with the hash of the current run. Measured
 * 2026-11-14 against a disposable consumer, four consecutive syncs with a
 * declared override:
 *
 * | run | upstream | prior receipt | `upstreamMoved` | warning |
 * |-----|----------|---------------|-----------------|---------|
 * | B   | v1       | —             | false           | silent  |
 * | C   | **v2**   | v1            | **true**        | printed |
 * | D   | v2       | v2            | false           | silent  |
 * | E   | v2       | v2            | false           | silent  |
 *
 * From run D on, the consumer holds v1 content against a v2 upstream and
 * nothing says so — the condition persists while the only signal for it has
 * been overwritten by the run that raised it. That is the same shape as the
 * refusal which recorded the consumer's bytes as its own base (`0088db7c`): it
 * fires once and then erases the evidence that it fired.
 *
 * ## The standing comparand
 *
 * The manifest base — the hash of what we LAST ACTUALLY WROTE to that
 * destination. A held path is never written, and `sync-to-repos.mjs` carries
 * its base forward untouched, so the base does not move while the hold stands.
 * `base !== upstream's current outbound form` therefore stays true on every run
 * until the operator lifts the override or upstream comes back to it. It is
 * also RETROACTIVE: it needs no record of any previous run, so a consumer whose
 * hold went stale months ago is reported on the first sync after this ships.
 *
 * ## Why one case still asks the receipt
 *
 * The base is upstream's content only where the outbound bytes are a function
 * of upstream alone. The co-owned JSON configs (`.vscode/mcp.json`, `.mcp.json`,
 * `.claude/settings.json`) are deep-merged with the consumer's own file when it
 * exists, so their base carries the consumer's keys too, and a base comparison
 * would report "upstream moved" for ever on a difference the CONSUMER made —
 * the cried-wolf shape that earns a gate a bypass. Those keep the prior-receipt
 * question, unchanged and still one-shot, and say so: `basis` is reported so a
 * reader can see which question was answerable rather than reading a weaker
 * answer as the strong one.
 *
 * `moved: null` is "undetermined", never "no" — no base and no prior record
 * means we have never had a comparand, the same fail-honest rule
 * `classifyAgainstBase` applies to a missing base.
 *
 * PURE. The `sha256:` prefix the manifest uses is tolerated on any input.
 *
 * @param {object} input
 * @param {string|null|undefined} input.baseHash — the consumer manifest's entry
 *   for this destination: what we last actually wrote there.
 * @param {string|null|undefined} input.priorHeldSha — `upstreamSha` from the
 *   previous receipt's `overridesHeld` entry, if any.
 * @param {string|null|undefined} input.outboundHash — the hash of the bytes
 *   this run would write.
 * @param {boolean} input.outboundDependsOnDisk — true when those bytes were
 *   merged with the consumer's existing file, which disqualifies the base as a
 *   statement about upstream.
 * @returns {{basis: 'base'|'receipt', moved: boolean|null, movedFrom: string|null}}
 */
export function classifyHeldStaleness({
  baseHash, priorHeldSha, outboundHash, outboundDependsOnDisk,
}) {
  const strip = (h) => (typeof h === 'string' && h ? h.replace(/^sha256:/, '') : null);
  const basis = outboundDependsOnDisk ? 'receipt' : 'base';
  const comparand = basis === 'base' ? strip(baseHash) : strip(priorHeldSha);
  const now = strip(outboundHash);
  if (!comparand || !now) return { basis, moved: null, movedFrom: null };
  return { basis, moved: comparand !== now, movedFrom: comparand };
}

/**
 * Decide what to do with one intended write.
 *
 * PURE — every git fact arrives as an argument. Ordered precedence; first match
 * wins:
 *
 *   1. an override claims the path         → HOLD   (consumer said so, in-repo)
 *   2. base state is not DIVERGED          → WRITE
 *   2b. diverged, but disk equals an earlier upstream version of the file (not a stale-checkout case) → WRITE_LOUD
 *   2c. 2b's stale-checkout case whose sync PR is proven CLOSED unmerged (no pull can deliver the base) → WRITE_LOUD
 *   3. diverged + operator passed the flag → WRITE_LOUD
 *   4. diverged + untracked in the consumer→ WRITE_LOUD
 *   5. diverged (tracked, or git unknown)  → REFUSE
 *
 * Rule 3 sits ABOVE the tracked test on purpose: `--overwrite-diverged` is the
 * documented escape hatch, and an escape hatch that still refuses is not one.
 * It stays loud, and the receipt records every path it consumed.
 *
 * Rule 5 has one sub-case with a different REMEDY, not a different action:
 * committed content whose base is still unabsorbed on a sync branch
 * (`vcs.staleSyncRef`, see `findUnabsorbedSyncBase`) is a checkout that is
 * behind its own sync PR. It still refuses — writing would leave uncommitted
 * edits that block the very pull that fixes it — but says "pull", never
 * "--overwrite-diverged".
 *
 * Rule 2c narrows that sub-case (upstream report 137f312d, storyline 2026-12-05): when `vcs.staleSyncPr` (see
 * lib/sync-pr-state.mjs `createSyncPrOracle`) proves the sync PR carrying the base was CLOSED unmerged, no pull will ever deliver it, so the
 * refusal's only premise is false. Then the ordinary evidence decides: an earlier upstream version is replaced (LOUD), and
 * anything else is consumer work (`diverged-committed`, the three-way remedy) — never the pull remedy that cannot work.
 *
 * @param {object} input
 * @param {'no-base'|'pristine'|'diverged'} input.baseState
 * @param {{tracked: boolean|null, matchesHead: boolean|null, staleSyncRef?: string|null, priorUpstream?: boolean|null,
 *   staleSyncPr?: {state: string, number: number|null}|null}|null} input.vcs
 * @param {boolean} input.overrideActive
 * @param {boolean} input.allowOverwriteDiverged
 * @returns {{action: 'write'|'write-loud'|'hold'|'refuse', reason: string}}
 */
export function decideAction({ baseState, vcs, overrideActive, allowOverwriteDiverged, blockAdoption = null }) {
  if (overrideActive) return { action: ACTION.HOLD, reason: 'consumer-override' };
  if (baseState !== BASE_STATE.DIVERGED) return { action: ACTION.WRITE, reason: baseState };
  // 1b/1c — a whole-file hold being swapped for a block hold (docs/plans/sync-skill-block-holds.md Q4). Placed ABOVE every
  // other WRITE_LOUD rule: a previously held file is consumer content until it is adopted, whatever git or history says,
  // so a pending adoption that is not eligible REFUSES before prior-upstream or untracked could overwrite it. The flag
  // stays the one escape hatch ("an escape hatch that still refuses is not one"), loud as ever.
  if (blockAdoption?.pending) {
    if (blockAdoption.eligible) return { action: ACTION.WRITE_LOUD, reason: 'block-hold-migration' };
    if (allowOverwriteDiverged) return { action: ACTION.WRITE_LOUD, reason: 'diverged-overwrite-flag' };
    return { action: ACTION.REFUSE, reason: 'block-hold-migration-blocked' };
  }
  // 2221: disk is byte-identical to an EARLIER upstream version of this file - a stale snapshot, not an edit. Nothing a consumer
  // typed can be lost by replacing it. The stale-checkout case keeps its own remedy (pull), so it is excluded here.
  if (vcs && vcs.priorUpstream === true && !vcs.staleSyncRef) {
    // LOUD, not quiet (audit R1 H14): equality with an older upstream blob cannot tell a stale snapshot from a DELIBERATE rollback, so the
    // replacement is printed and recorded and the prose names the declaration that keeps it.
    return { action: ACTION.WRITE_LOUD, reason: 'diverged-prior-upstream' };
  }
  // 2c: the stale-checkout exclusion above exists ONLY for its pull remedy. A sync PR proven closed-unmerged will never be pulled.
  const staleButClosed = Boolean(vcs && vcs.matchesHead === true && vcs.staleSyncRef && vcs.staleSyncPr?.state === SYNC_PR_STATE.CLOSED);
  if (staleButClosed && vcs.priorUpstream === true) {
    return { action: ACTION.WRITE_LOUD, reason: 'diverged-closed-sync-pr' };
  }
  if (allowOverwriteDiverged) {
    return { action: ACTION.WRITE_LOUD, reason: 'diverged-overwrite-flag' };
  }
  if (vcs && vcs.tracked === false) {
    return { action: ACTION.WRITE_LOUD, reason: 'diverged-untracked' };
  }
  // `tracked: null` means git could not answer. Fail CLOSED: an unanswerable
  // question about whether we are about to destroy committed work is not
  // evidence that we are not. A consumer with no git at all is the one case
  // this inconveniences, and `--overwrite-diverged` covers it.
  if (vcs && vcs.matchesHead === true && vcs.staleSyncRef && !staleButClosed) {
    return { action: ACTION.REFUSE, reason: 'diverged-stale-checkout' };
  }
  return {
    action: ACTION.REFUSE,
    reason: vcs && vcs.matchesHead === true ? 'diverged-committed'
      : vcs && vcs.tracked === true ? 'diverged-uncommitted'
        : 'diverged-vcs-unknown',
  };
}

/**
 * One-line operator prose for a decision. Kept beside the decision table so a
 * new reason cannot ship without a message.
 *
 * @param {string} reason
 * @returns {string}
 */
export function describeReason(reason) {
  switch (reason) {
    // The two WRITE reasons. Not rendered on today's output lines — a plain
    // write says nothing — but present because the contract is "every reason
    // the table can emit has prose", and a contract with a hole in it is one a
    // future caller falls into.
    case BASE_STATE.NO_BASE:
      return 'no prior record of this destination — writing it fresh';
    case BASE_STATE.PRISTINE:
      return 'unchanged since our last sync — safe to replace';
    case 'consumer-override':
      return 'held by .sync-overrides.json';
    case 'diverged-committed':
      return 'content is COMMITTED in this repo — overwriting reverts merged work';
    case 'diverged-stale-checkout':
      return 'this checkout lags a sync commit HEAD never absorbed — NOT a consumer edit; the remedy for its sync PR is below';
    case 'diverged-uncommitted':
      return 'tracked, with uncommitted local changes — overwriting loses them irrecoverably';
    case 'diverged-vcs-unknown':
      return 'changed since our last sync and git could not say whether it is tracked';
    case 'diverged-untracked':
      return 'changed since our last sync; untracked here (upstream-owned — fix upstream, not this copy)';
    case 'diverged-closed-sync-pr':
      return 'equals an earlier upstream version, and the sync PR that carried our last write was CLOSED unmerged (no pull can deliver it) - replaced; declare it in .sync-overrides.json to keep it';
    case 'diverged-prior-upstream':
      return 'equals an earlier upstream version (a stale snapshot, or a deliberate rollback) - replaced; declare it in .sync-overrides.json to keep it';
    case 'diverged-overwrite-flag':
      return 'changed since our last sync; overwritten because --overwrite-diverged was passed';
    case 'block-hold-migration':
      return 'a whole-file hold adopted as a block hold (adoptHeldFile): upstream content restored, the declared block kept';
    case 'block-hold-migration-blocked':
      return 'held whole-file until now, and not yet adoptable as a block hold — the file is kept as it is';
    default:
      return reason;
  }
}

/**
 * Ask the consumer's git what it knows about one path. IMPURE.
 *
 * Two questions, two cheap execs, and only ever asked about a path already
 * known to be diverged — in steady state a handful per run, so this is not on
 * the hot path for the 751-file bundle.
 *
 * Never throws: any git failure yields `{tracked: null, matchesHead: null}`,
 * which `decideAction` treats as fail-closed.
 *
 * @param {string} repoRoot
 * @param {string} relPath — POSIX-separated, repo-relative
 * @returns {{tracked: boolean|null, matchesHead: boolean|null}}
 */
export function readVcsState(repoRoot, relPath) {
  const UNKNOWN = { tracked: null, matchesHead: null };
  const git = (args) => spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf-8', windowsHide: true,
  });

  // "git answered no" and "git could not run" are DIFFERENT, and collapsing
  // them fails OPEN — the one direction this guard must never fail. git uses
  // exit 1 for an honest negative (`--verify --quiet` on a missing ref,
  // `ls-files --error-unmatch` on an unmatched path) and 128 for a fatal error
  // (not a repository, corrupt index, no HEAD yet). Anything that is not 0 or 1
  // is therefore an unanswered question, and `decideAction` refuses on it.
  const answered = (r) => !r.error && (r.status === 0 || r.status === 1);

  const head = git(['rev-parse', '--verify', '--quiet', `HEAD:${relPath}`]);
  if (!answered(head)) return UNKNOWN;
  const headBlob = head.status === 0 ? head.stdout.trim() : null;

  if (!headBlob) {
    // Not in HEAD. It may still be tracked (added, never committed) — that is
    // consumer work too, and `ls-files` is the only thing that can see it.
    const indexed = git(['ls-files', '--error-unmatch', '--', relPath]);
    if (!answered(indexed)) return UNKNOWN;
    return { tracked: indexed.status === 0, matchesHead: false };
  }

  const disk = git(['hash-object', '--', relPath]);
  if (disk.error || disk.status !== 0) return { tracked: true, matchesHead: null };
  return { tracked: true, matchesHead: disk.stdout.trim() === headBlob };
}

/** Branch prefix `sync:pr` commits a consumer's sync on (`branchNameFor`). */
export const SYNC_BRANCH_PREFIX = 'chore/sync-';

/**
 * Is the recorded base still sitting UNABSORBED on a sync branch — i.e. is this
 * checkout behind its own sync PR, rather than carrying a consumer edit? IMPURE.
 *
 * ## The incident
 *
 * 2026-09-29, `storyline`: 11 tracked files refused as "COMMITTED in this repo
 * — overwriting reverts merged work", with `--overwrite-diverged` offered as a
 * remedy. Every one was byte-identical to an OLDER upstream version; none
 * carried a storyline edit. `sync:pr` had committed the newer sync onto
 * `chore/sync-e3c29944`, switched back to `main` — which restored the old
 * committed bytes — and auto-merged the PR on GitHub. Nobody pulled. The
 * gitignored manifest still named the newer bytes as base, so disk ≠ base and
 * the classifier called our own stale content consumer work.
 *
 * ## The signal, and why it needs both halves
 *
 * 1. The base bytes are the tip content of some `chore/sync-*` ref (local or
 *    remote-tracking) — the sync's own commit holds exactly what it wrote.
 * 2. HEAD's history for this path never contained that blob.
 *
 * (1) alone is wrong: after the PR squash-merges and is pulled, the sync branch
 * is STILL "unmerged" by ancestry, so a genuine consumer edit made afterwards
 * would match (1) forever. (2) is what separates them — once HEAD absorbed the
 * base, any later difference is the consumer's.
 *
 * The base is the sha256 of the bytes the sync wrote, which may be CRLF (see
 * `eolInsensitiveEqual`); a blob is LF-normalised, so both forms are tried.
 *
 * Never throws; any git failure is `null` (the caller then keeps the generic
 * refusal, which is the fail-closed direction).
 *
 * @param {string} repoRoot
 * @param {string} relPath — POSIX-separated, repo-relative
 * @param {string|null|undefined} baseHash — manifest value, `sha256:` optional
 * @returns {string|null} the short ref name holding the base, or null
 */
export function findUnabsorbedSyncBase(repoRoot, relPath, baseHash) {
  const base = typeof baseHash === 'string' ? baseHash.replace(/^sha256:/, '') : null;
  if (!base) return null;
  const git = (args, opts = {}) => spawnSync('git', ['-C', repoRoot, ...args], {
    windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts,
  });
  const text = (r) => (r.error || r.status !== 0 ? null : String(r.stdout).trim());

  const refs = text(git(['for-each-ref', '--format=%(refname:short)',
    `refs/heads/${SYNC_BRANCH_PREFIX}*`, `refs/remotes/*/${SYNC_BRANCH_PREFIX}*`], { encoding: 'utf-8' }));
  if (!refs) return null;

  const sha = (buf) => createHash('sha256').update(buf).digest('hex');
  for (const ref of refs.split('\n').filter(Boolean)) {
    const blob = text(git(['rev-parse', '--verify', '--quiet', `${ref}:${relPath}`], { encoding: 'utf-8' }));
    if (!blob) continue;
    const bytes = git(['cat-file', 'blob', blob]);
    if (bytes.error || bytes.status !== 0) continue;
    const lf = bytes.stdout;
    const matches = sha(lf) === base
      || (!lf.includes(0) && sha(Buffer.from(lf.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1')) === base);
    if (!matches) continue;
    // Half (2): has HEAD ever held this exact blob at this path?
    const absorbed = git(['log', '-n', '1', '--format=%H', `--find-object=${blob}`, 'HEAD', '--', relPath],
      { encoding: 'utf-8' });
    if (absorbed.error || absorbed.status !== 0) return null;
    if (String(absorbed.stdout).trim()) return null;
    return ref;
  }
  return null;
}

/** What the sync-PR oracle can say about the PR carrying a stale base. `null` on a vcs means no oracle was asked. */
export const SYNC_PR_STATE = Object.freeze({
  CLOSED: 'closed', OPEN: 'open', OPEN_UNRELATED: 'open-unrelated', MERGED: 'merged', UNKNOWN: 'unknown',
});
/**
 * `readVcsState` plus the stale-checkout question, asked only when the answer
 * could change the remedy (committed content). IMPURE; never throws.
 *
 * @param {string} repoRoot
 * @param {string} relPath
 * @param {string|null|undefined} baseHash
 * @param {{syncPrOracle?: {stateOf: (ref: string) => {state: string, number: number|null}}|null}} [opts] — asked ONLY when a
 *   stale ref was found, so steady state costs no gh call; absent, `staleSyncPr` is null and nothing else changes
 * @returns {{tracked: boolean|null, matchesHead: boolean|null, staleSyncRef: string|null,
 *   staleSyncPr: {state: string, number: number|null}|null}}
 */
export function readDivergenceVcs(repoRoot, relPath, baseHash, { syncPrOracle = null } = {}) {
  const vcs = readVcsState(repoRoot, relPath);
  const staleSyncRef = vcs.matchesHead === true ? findUnabsorbedSyncBase(repoRoot, relPath, baseHash) : null;
  return {
    ...vcs,
    staleSyncRef,
    staleSyncPr: staleSyncRef && syncPrOracle ? syncPrOracle.stateOf(staleSyncRef) : null,
  };
}

/**
 * The operator-facing REFUSED block for one target. PURE — returns lines.
 *
 * Stale-checkout refusals get their own remedy and are kept OUT of the
 * "resolve one of three ways" list: for them `--overwrite-diverged` is the
 * wrong answer (it leaves uncommitted edits that block the pull that fixes
 * it), and printing it beside them is exactly what misled on 2026-09-29.
 *
 * @param {Array<{path: string, reason: string, staleSyncRef?: string|null}>} refusals
 * @param {{repoPath: string, receiptPath: string, overridesPath: string,
 *   colors?: {R?: string, Y?: string, D?: string, X?: string}}} ctx
 * @returns {string[]}
 */
export function formatRefusalReport(refusals, { repoPath, receiptPath, overridesPath, colors = {} }) {
  const { R = '', Y = '', D = '', X = '' } = colors;
  // "changed in this repo" is false for a stale checkout: nobody here changed them; the last sync's PR simply is not on this checkout's branch.
  const allStale = refusals.every((r) => r.reason === 'diverged-stale-checkout');
  const lines = [`  ${R}REFUSED${X} ${refusals.length} file(s) ${allStale ? "differ from the last sync's recorded base because that sync's PR is not merged into this checkout" : 'differ from what the last sync recorded (changed here, or a sync PR not merged into this checkout)'} — not overwritten:`];
  for (const { path, reason, staleSyncRef } of refusals.slice(0, 20)) {
    const where = staleSyncRef ? ` [${staleSyncRef}]` : '';
    lines.push(`    ${R}diverged${X} ${path} ${D}(${describeReason(reason)})${where}${X}`);
  }
  if (refusals.length > 20) lines.push(`    ${D}... ${refusals.length - 20} more (all listed in ${receiptPath})${X}`);

  // Grouped by REASON, not by a ref being present: a closed sync PR whose bytes are not upstream's still carries its ref, and it
  // is consumer work (three-way remedy), never a pull.
  const stale = refusals.filter((r) => r.reason === 'diverged-stale-checkout');
  if (stale.length) {
    const refs = [...new Set(stale.map((r) => r.staleSyncRef).filter(Boolean))].join(', ');
    lines.push(`    ${Y}${stale.length} of these are this checkout lagging a sync commit (${refs}), not consumer edits — NOT --overwrite-diverged:${X}`);
    for (const line of staleRemedies(stale, repoPath)) lines.push(`    ${D}  • ${line}${X}`);
  }
  if (stale.length < refusals.length) {
    lines.push(`    ${D}Resolve ${stale.length ? 'the rest' : 'it'} one of three ways:${X}`);
    lines.push(`    ${D}  • keep the divergence: declare each path in ${overridesPath} with a reason${X}`);
    lines.push(`    ${D}  • adopt upstream: revert your change, then re-run the sync${X}`);
    lines.push(`    ${D}  • discard the divergence deliberately: re-run with --overwrite-diverged${X}`);
    lines.push(`    ${D}  If upstream's version is WRONG for consumers, say so: cross-skill.mjs upstream report${X}`);
  }
  return lines;
}

/**
 * One remedy line per distinct (state, PR) among stale-checkout refusals — the "Remedy printed" column of the plan's table.
 * `null` (no oracle was asked) keeps the pre-oracle wording. PURE.
 *
 * @param {Array<{staleSyncRef?: string|null, staleSyncPr?: {state: string, number: number|null, repo?: string|null}|null}>} stale
 * @param {string} repoPath
 * @returns {string[]}
 */
function staleRemedies(stale, repoPath) {
  const pull = `\`git pull --ff-only\` in ${repoPath}`;
  const seen = new Map();
  for (const r of stale) {
    const pr = r.staleSyncPr ?? null;
    const branch = typeof r.staleSyncRef === 'string' && r.staleSyncRef.includes(SYNC_BRANCH_PREFIX)
      ? r.staleSyncRef.slice(r.staleSyncRef.indexOf(SYNC_BRANCH_PREFIX)) : r.staleSyncRef;
    const n = pr?.number != null ? `#${pr.number}` : 'that sync PR';
    let line;
    switch (pr?.state ?? null) {
      case null: line = `merge that sync PR if still open, run ${pull}, then re-run the sync`; break;
      case SYNC_PR_STATE.OPEN: line = `sync PR ${n} (${branch}) carries this base and is open: merge it and run ${pull}, or close it; then re-run the sync`; break;
      case SYNC_PR_STATE.OPEN_UNRELATED: line = `sync PR ${n} is open, so the sync cannot prove no pull will deliver ${branch}'s base: inspect ${n} and close it if superseded (sync:pr does this), then re-run`; break;
      case SYNC_PR_STATE.MERGED: line = `sync PR ${n} (${branch}) was merged: run ${pull}, then re-run the sync`; break;
      default: {
        // The branch is attacker-shaped text (any git ref): quote it. Name the repository too, since the sync may be launched from
        // another checkout than the consumer's, where a bare `gh pr list` would query the wrong repo.
        const repo = pr?.repo ? ` --repo ${shellQuoteSingle(pr.repo)}` : '';
        const where = pr?.repo ? '' : ` (run it inside ${repoPath})`;
        line = `could not confirm the state of ${branch}'s sync PR (\`gh pr list${repo} --head ${shellQuoteSingle(branch)} --state all\`${where}): if it was CLOSED unmerged, re-run once gh can answer — closure is one of the checks before the sync can adopt the file (the others: no open sync PR, a current base, and bytes that equal an earlier upstream version), and a refusal will say which failed; if OPEN, merge or close it; if MERGED, pull`;
      }
    }
    seen.set(line, true);
  }
  return [...seen.keys()];
}

/**
 * DIAGNOSTIC only (no decision reads it): what the source's `shallow` file holds at this instant, to identify its writer. Carries
 * oids, size and times, never a path (sensitive-path rules). Never throws; a file it cannot read is said so.
 */
function describeShallowFile(sourceRoot, run) {
  try {
    const r = run(['rev-parse', '--git-path', 'shallow']);
    if (r.error || r.status !== 0) return { exists: null, code: 'shallow-path-unknown' };
    // Only the line ending git printed is removed: a directory name may itself end in a space.
    const file = path.resolve(sourceRoot, String(r.stdout).replace(/\r?\n$/, ''));
    // ONE descriptor for facts and content, so a concurrent replace cannot pair one file's times with another's oids. Bounded read.
    const fd = fs.openSync(file, 'r');
    try {
      const st = fs.fstatSync(fd);
      const buf = Buffer.alloc(Math.min(st.size, 4096));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const oids = buf.toString('utf-8', 0, n).split('\n').filter((l) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(l));
      return { exists: true, size: st.size, mtime: st.mtime.toISOString(), ageMs: Math.round(Date.now() - st.mtimeMs), total: st.size > n ? null : oids.length, truncated: st.size > n, oids: oids.slice(0, 5) };
    } finally { fs.closeSync(fd); }
  } catch (err) {
    return err?.code === 'ENOENT' ? { exists: false } : { exists: null, code: err?.code ?? 'unknown' };
  }
}

/**
 * Run-scoped answer to "is this file's content an EARLIER version of what upstream ships at this path?" (proposal 2221).
 *
 * A consumer's snapshot that is merely OUT OF DATE (disk equals upstream's version from two syncs ago, so it no longer equals the
 * manifest's recorded base) used to be refused as if the consumer had edited it. The source repo's own history is the oracle: if the
 * disk bytes equal a blob that upstream once held at the source path, nothing the consumer typed can be lost by replacing them.
 *
 * Work is bounded at the RUN, not just per path (audit R1 M2): one `git log --raw` per source path, ONE `git cat-file --batch`
 * invocation per path for the blobs not already cached, a blob cache shared across paths, and a total blob budget. When the budget
 * is spent, or any git call fails, the answer is `null` - which `decideAction` reads as today's refusal. The result is never
 * `false` for "could not look", so an unanswered question cannot be mistaken for a negative one.
 *
 * A REWRITTEN destination (path rewrites, banner, JSON re-serialisation) never holds raw source bytes, so the caller passes a
 * `render` (and `acceptRaw: false` when this destination has rewrites, so a raw blob never counts there) that turns an earlier source blob into the bytes today's outbound pipeline would have produced from it; the disk hash is then
 * compared against those RENDERED bytes too. Equality with an upstream-derived render is the same evidence as equality with a raw blob
 * (nothing the consumer typed can be lost); it is NOT proof the sync once deployed those bytes. Retained blob bodies are COPIED and byte-
 * capped (`maxRenderBlobBytes` per blob, `maxRetainedBytes` in total); a blob that cannot be rendered for ANY reason (binary, over a cap,
 * the render threw) leaves the question unanswered, so the answer is `null`, never `false`.
 *
 * @param {{sourceRoot: string, perPathMax?: number, totalBudget?: number, maxRenderBlobBytes?: number, maxRetainedBytes?: number,
 *   git?: (args: string[], opts?: {input?: Buffer}) => {status: number|null, stdout: Buffer, error?: Error}}} opts - `git` is a test seam
 * @returns {{matches: (srcRel: string, diskHash: string|null|undefined, opts?: {render?: (text: string) => string, acceptRaw?: boolean}) => boolean|null,
 *   stats: {logCalls: number, batchCalls: number, blobsRead: number, exhausted: boolean, retainedBytes: number},
 *   _retained: Map<string, {body: Buffer|null, binary: boolean}>}}
 */
export function createPriorUpstreamResolver({
  sourceRoot, perPathMax = 100, totalBudget = 2000, maxRenderBlobBytes = 2 * 1024 * 1024, maxRetainedBytes = 64 * 1024 * 1024, git,
}) {
  // The environment is sanitised: an inherited GIT_DIR / GIT_OBJECT_DIRECTORY outranks `-C` and would answer for another repository (audit R2 H1).
  const run = git ?? ((args, { input } = {}) => spawnSync('git', ['-C', sourceRoot, ...args], {
    windowsHide: true, maxBuffer: 256 * 1024 * 1024, env: sanitizeGitEnv(sourceRoot), ...(input ? { input } : {}),
  }));
  const stats = { logCalls: 0, batchCalls: 0, blobsRead: 0, exhausted: false, retainedBytes: 0, renderFailures: 0, slotIncomparable: 0,
    // Why an answer was null, for the abort block (2026-12-06: logCalls 0 could not say whether the oracle was asked, or what the shallow probe said).
    // shallowProbe is run-wide (asked once); outcomes is PER SOURCE PATH, so an abort naming several files reports each one's own answer.
    shallowProbe: null, outcomes: Object.create(null) };
  /** @type {Map<string, {body: Buffer|null, binary: boolean}>} blob oid -> its OWN copy of the body (null: binary, over a cap, or never read) */
  const retained = new Map();
  /** @type {Map<string, string[]|null>} blob oid -> [sha256 of the LF bytes, sha256 of the CRLF form], null when unreadable */
  const blobHashes = new Map();
  /** @type {Map<string, string[]|null>} source path -> blob oids ever held there, null when history was unreadable */
  const pathBlobs = new Map();
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');
  const ok = (r) => !r.error && r.status === 0;

  // A shallow source holds only part of the history: "no earlier version matched" would be a claim about commits that are absent. Asked
  // once; anything but an affirmative "not shallow" makes every answer null (audit R1 M7).
  let complete;
  function historyIsComplete() {
    if (complete === undefined) {
      const r = run(['rev-parse', '--is-shallow-repository']);
      complete = ok(r) && String(r.stdout).trim() === 'false';
      // Git's stderr can carry an absolute checkout path (sensitive-path rules): record a CLASS of failure, never the text.
      const err = String(r.stderr ?? '');
      const kind = /dubious ownership/i.test(err) ? 'dubious-ownership' : /not a git repository/i.test(err) ? 'not-a-git-repository' : /permission denied|EACCES/i.test(err) ? 'permission-denied' : err.trim() ? 'other' : 'none';
      stats.shallowProbe = { status: r.status ?? null, stdout: String(r.stdout ?? '').trim().slice(0, 40), error: r.error?.code ?? null, stderrKind: kind };
      // Read NOW: whoever wrote it may remove it before the abort block prints (flake a64c1d9e0b7f, writer unknown).
      if (stats.shallowProbe.stdout === 'true') stats.shallowProbe.shallowFile = describeShallowFile(sourceRoot, run);
    }
    return complete;
  }

  function blobsOf(srcRel) {
    if (!historyIsComplete()) return null;
    if (pathBlobs.has(srcRel)) return pathBlobs.get(srcRel);
    stats.logCalls++;
    // :(literal) - a source path such as scripts/lib/[ab].mjs must name that file, never a glob over others (audit R1 H6/H8).
    const r = run(['log', '-n', String(perPathMax), '--no-renames', '--raw', '--no-abbrev', '--format=', '--', `:(literal)${srcRel}`]);
    let oids = null;
    if (ok(r)) {
      oids = [];
      for (const line of String(r.stdout).split('\n')) {
        // :100644 100644 <old> <new> M\t<path>   - <new> is all zeros for a delete
        const m = /^:\d+ \d+ [0-9a-f]{40} ([0-9a-f]{40}) \w\t/.exec(line);
        if (m && !/^0+$/.test(m[1]) && !oids.includes(m[1])) oids.push(m[1]);
      }
    }
    pathBlobs.set(srcRel, oids);
    return oids;
  }

  /** Read every uncached blob in ONE batch call. Returns false when the budget or git could not cover them. */
  function load(oids) {
    const need = oids.filter((o) => !blobHashes.has(o));
    if (need.length === 0) return true;
    if (stats.blobsRead + need.length > totalBudget) { stats.exhausted = true; return false; }
    stats.batchCalls++;
    const r = run(['cat-file', '--batch'], { input: Buffer.from(`${need.join('\n')}\n`) });
    if (!ok(r)) return false;
    const out = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout);
    let pos = 0;
    for (const oid of need) {
      const nl = out.indexOf(0x0a, pos);
      if (nl < 0) return false;
      const header = out.subarray(pos, nl).toString('latin1');
      const m = /^([0-9a-f]{40}) blob (\d+)$/.exec(header);
      if (!m || m[1] !== oid) { blobHashes.set(oid, null); pos = nl + 1; continue; }
      const size = Number(m[2]);
      const body = out.subarray(nl + 1, nl + 1 + size);
      pos = nl + 1 + size + 1;
      stats.blobsRead++;
      const binary = body.includes(0);
      // Copy, never keep the subarray view: a view pins the WHOLE batch stdout allocation. Admission is checked BEFORE adding.
      const keep = !binary && body.length <= maxRenderBlobBytes && stats.retainedBytes + body.length <= maxRetainedBytes;
      if (keep) stats.retainedBytes += body.length;
      // allocUnsafeSlow: its own allocation. Buffer.from(small) is sliced from Node's shared 8 KiB pool, so a retained 100-byte body would
      // pin a pool slab that retainedBytes does not count (audit-code R1 M1).
      let copy = null;
      if (keep) { copy = Buffer.allocUnsafeSlow(body.length); body.copy(copy); }
      retained.set(oid, { body: copy, binary });
      const crlf = body.includes(0) ? null : Buffer.from(body.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1');
      blobHashes.set(oid, [sha(body), crlf ? sha(crlf) : sha(body)]);
    }
    return true;
  }

  /**
   * `{hashes: [LF, CRLF], hits}` of `render(blob)`, or null when that blob cannot be rendered for any reason. `render` returns the
   * rendered text, or `{content, hits}` (hits = how many rewrites the pipeline applied to THIS blob). Never cached: a render depends
   * on the consumer. A failure is counted (`stats.renderFailures`) so a renderer regression is not silently a conservative refusal.
   */
  function renderedInfo(oid, render) {
    const entry = retained.get(oid);
    if (!entry || entry.body === null) return null;
    try {
      const r = render(entry.body.toString('utf8'));
      const out = typeof r === 'string' ? r : r?.content;
      if (typeof out !== 'string') { stats.renderFailures++; return null; }
      return { hashes: [sha(out), sha(out.replace(/\r?\n/g, '\r\n'))], hits: typeof r === 'string' ? undefined : r.hits };
    } catch (err) {
      // A declared slot that an EARLIER upstream version predates is expected, not a renderer fault: that blob is incomparable
      // (never a match, so never overwrite permission), counted apart so a real renderer regression stays visible.
      // Only `slot-missing` is the expected pre-marker case; any other slot error in history is a real render failure.
      if (err?.name === 'SlotError' && err.code === 'slot-missing') stats.slotIncomparable++; else stats.renderFailures++;
      return null;
    }
  }

  return {
    stats,
    _retained: retained,
    matches(srcRel, diskHash, { render, acceptRaw = true } = {}) {
      const out = (stats.outcomes[srcRel] ??= { asked: 0, nullWhy: null });
      out.asked++;
      out.nullWhy = null;
      const disk = typeof diskHash === 'string' ? diskHash.replace(/^sha256:/, '') : null;
      if (!disk) { out.nullWhy = 'no-disk-hash'; return null; }
      const oids = blobsOf(srcRel);
      if (!oids) { out.nullWhy = complete === false ? 'history-incomplete' : 'log-failed'; return null; }
      if (!load(oids)) { out.nullWhy = 'blob-load-failed'; return null; }
      let unanswered = !render && !acceptRaw; // nothing was asked of any blob: that is not a negative
      for (const o of oids) {
        const raw = blobHashes.get(o);
        if (raw === null || raw === undefined) { unanswered = true; continue; }
        const rendered = render ? renderedInfo(o, render) : null;
        // Raw bytes count only when the pipeline would NOT have rewritten THIS blob (audit-code R1 H1-H3): a raw copy of a blob that has
        // rewrites is a consumer who removed them, whatever the current version of the file looks like.
        // FAIL CLOSED (audit-code R2 H2/H3): when a render was requested but this blob could not be rendered (it threw, is binary, or is over
        // a retention cap) its rewrite eligibility is unknown, so its raw bytes prove nothing: the answer is unanswered, never a match.
        const rawEligible = acceptRaw && (!render || (rendered !== null && !(rendered.hits > 0)));
        if (rawEligible && raw.includes(disk)) return true; // one genuine upstream blob proves it, whatever else failed
        if (render) {
          if (rendered === null) unanswered = true;
          else if (rendered.hashes.includes(disk)) return true;
        }
      }
      if (unanswered) out.nullWhy = 'blob-unanswered';
      return unanswered ? null : false;
    },
  };
}

// ── Block-hold adoption (docs/plans/sync-skill-block-holds.md Q4) ───────────
//
// A consumer swapping a whole-file hold for a block hold leaves a DIVERGED,
// tracked file behind (it held its own version), which the table above
// refuses — correctly, in general. These three pure functions decide the one
// case where replacing it is safe and consented to.

/**
 * The consent token for adopting a held file: `sha256:` + the first 16 hex of
 * the SHA-256 of its LF-canonical bytes. ONE function, so the value the refusal
 * prints is the value the check compares, and a clean CRLF checkout of the same
 * commit yields the same token.
 *
 * @param {Buffer|string} bytes
 * @returns {string}
 */
export function adoptionToken(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes ?? ''), 'utf-8');
  return `sha256:${createHash('sha256').update(canonicalizeEol(buf)).digest('hex').slice(0, 16)}`;
}

/**
 * Where is this path in the hold → block lifecycle, by the committed receipt?
 *
 * Reads entries newest-first and stops at the first that RECORDS the path as
 * held (`overridesHeld`) or block-applied (`blocksApplied`). Entries that only
 * refused or failed it record neither, so a failed attempt never erases the
 * evidence a retry needs. `pending` additionally requires a CURRENT block
 * declaration and no whole-file override: a consumer that drops a hold without
 * adopting blocks keeps today's decision table unchanged.
 *
 * @param {object[]} entries — `readSyncReceipt(...).entries`, newest first
 * @param {string} p
 * @param {{hasBlocks: boolean, hasOverride: boolean}} current
 * @returns {'pending'|'adopted'|'none'}
 */
export function adoptionState(entries, p, { hasBlocks, hasOverride }) {
  const last = lastHoldRecord(entries, p);
  if (last === 'held') return hasBlocks && !hasOverride ? 'pending' : 'none';
  return last === 'blocks' ? 'adopted' : 'none';
}

/** Is the newest record of this path still a whole-file hold? */
export function holdOutstanding(entries, p) {
  return lastHoldRecord(entries, p) === 'held';
}

/** `'held'`, `'blocks'`, or null when the newest record hands the file back to the sync or there is none. */
function lastHoldRecord(entries, p) {
  const named = (list) => (list || []).some((x) => (typeof x === 'string' ? x : x?.path) === p);
  for (const e of entries || []) {
    if (named(e?.overridesHeld)) return 'held';
    if (named(e?.blocksApplied)) return 'blocks';
    // A later ordinary write, or an unchanged file released, SUPERSEDES an older hold: there is nothing to adopt.
    if (named(e?.created) || named(e?.updated) || named(e?.divergedOverwritten) || named(e?.released)) return null;
  }
  return null;
}

/**
 * Is a pending adoption eligible? PURE. `failed` names the first unmet condition
 * (the plan's letters), so the refusal says exactly what to fix.
 *
 *   (c) every fragment occurs verbatim (EOL-folded) in the held file — the
 *       consumer MOVED its block into the fragment, rather than abandoning it;
 *   (d) the held file is committed as-is (`matchesHead`) — every replaced byte
 *       is recoverable from git, so uncommitted or untracked work never is;
 *   (e) `adoptHeldFile` names exactly these bytes — consent bound to one held
 *       generation, so a stale flag cannot adopt a later edit.
 *
 * @param {object} a
 * @param {Buffer} a.diskBytes
 * @param {Array<{content: string}>} a.fragments
 * @param {boolean|null} a.matchesHead
 * @param {string|null} a.adoptHeldFile — the declared token, if any
 * @returns {{eligible: boolean, failed: 'c'|'d'|'e'|null, token: string}}
 */
export function assessBlockMigration({ diskBytes, fragments, matchesHead, adoptHeldFile }) {
  const token = adoptionToken(diskBytes);
  const fold = (x) => canonicalizeEol(Buffer.isBuffer(x) ? x : Buffer.from(String(x ?? ''), 'utf-8')).toString('utf-8');
  // WHOLE lines: framed by newlines on both sides, so `packaged\n` never matches inside `packaged-other\n`.
  let disk = `\n${fold(diskBytes)}`;
  if (!disk.endsWith('\n')) disk += '\n';
  const missing = (fragments || []).some((f) => {
    const frag = fold(f.content);
    return !frag.trim() || !disk.includes(`\n${frag.endsWith('\n') ? frag : `${frag}\n`}`);
  });
  if (missing) return { eligible: false, failed: 'c', token };
  if (matchesHead !== true) return { eligible: false, failed: 'd', token };
  if (adoptHeldFile !== token) return { eligible: false, failed: 'e', token };
  return { eligible: true, failed: null, token };
}

/** One line of operator prose per unmet adoption condition. */
export function describeAdoptionFailure(failed, token) {
  switch (failed) {
    case 'c': return 'the held file does not contain every declared fragment verbatim — move the block into its fragment file first';
    case 'd': return 'the held file has uncommitted changes (or is untracked) — commit it first, so everything replaced stays recoverable from git';
    case 'e': return `review the dry-run diff, then set "adoptHeldFile": "${token}" on its block entry to adopt exactly these bytes`;
    default: return '';
  }
}
