/**
 * @fileoverview `.sync-receipt.json` — the sync's in-repo trace.
 *
 * ## Why a COMMITTED artifact, against the generated-artifact policy
 *
 * AGENTS.md's policy sends any generated file carrying volatile provenance
 * (timestamps, HEAD shas) to Category A — gitignored — because a tracked file
 * whose dirtiness carries no information is churn. This file carries a
 * timestamp and a commit sha and is nevertheless COMMITTED, deliberately, and
 * the policy's own test is why: *does its dirtiness carry information?* Here it
 * is the only information there is.
 *
 * The manifest already records what a sync wrote — and is gitignored, which is
 * precisely why the 2026-08-29 reversion (upstream report `5b1a121e`) was
 * invisible: four pieces of merged work were reverted, `git status` showed
 * ordinary uncommitted edits, and nothing in the repo said a sync had run. The
 * receipt is not a derived view of source; it is an EVENT RECORD, the same
 * category as a changelog. A sync that changes nothing rewrites nothing (see
 * `receiptShouldWrite` below), so it does not churn on no-op syncs.
 *
 * ## Why the record is a LIST, not one object (v2, upstream report `1fb43574`)
 *
 * v1 held a single object, rewritten wholesale each run. The sync writes it to
 * the working tree and does NOT commit it, so the record only becomes durable
 * when a human commits — and any second sync inside that window overwrote the
 * first's `created` / `updated` lists and source commit, with nothing anywhere
 * recording the loss. Reproduced by construction 2026-09-03: sync A created 771
 * files, sync B (no commit between) created 1, and the receipt then read
 * `created: 1` with A's 771 paths, timestamp and commit sha unrecoverable —
 * untracked, absent from `HEAD`, absent from every object in the repo.
 *
 * The premise that design rested on —
 * `repo-scoped-skill-surfaces-and-installer.md:484`, *"Concurrency: none.
 * Single-operator CLI; withFileLock already guards the receipt"* — is wrong
 * twice: no lock has ever guarded this file, and a lock could not help if one
 * did. The race is not between two writers; it is between a WRITE and a COMMIT
 * performed by a human at an unbounded later time. One operator running several
 * agent sessions against one checkout is the ordinary case, not an edge case.
 *
 * So the file holds a BOUNDED LIST of recent syncs, newest first. Entry 0 still
 * answers "what did the last sync do"; a second session's sync is ADDITIVE, so
 * it can no longer destroy a record it did not produce; and because each entry
 * names its own source commit and timestamp, a session that finds a dirty
 * receipt carrying an entry it did not produce has no attestation problem — it
 * commits a log, it does not vouch for a sync it never observed.
 *
 * Self-committing (the other candidate) was rejected: the sync deliberately
 * never commits in a consumer, that repo's working tree is the human's, and a
 * commit would fire their hooks and bundle unrelated staged work.
 *
 * The one thing a reader must never do is CLOBBER a shape it cannot judge — a
 * consumer synced from a NEWER bundle carries a version this code cannot merge,
 * and rewriting it would destroy exactly the history this exists to keep.
 * `readSyncReceipt` reports `unsupported`; the caller then declines to write.
 *
 * ## What it is for
 *
 * 1. A reviewer sees `.sync-receipt.json` in a diff and knows a sync ran, from
 *    which upstream commit, and what it touched — before approving a PR whose
 *    other 40 files were written by a tool.
 * 2. CI can read it without any of the sync's own machinery: it is committed,
 *    so it reaches linked worktrees, which the gitignored manifest never does.
 * 3. `overridesHeld[].upstreamMoved` makes a STALE override visible. An override
 *    freezes a path; it must not also freeze the consumer's knowledge that
 *    upstream has since changed it. It is a STANDING verdict: `true` is
 *    restated on every run while the hold is behind upstream, because the
 *    question is asked of the manifest base rather than of this file — asking
 *    this file made the answer true for exactly the one run that wrote it.
 *    `upstreamMovedBasis` names which comparand answered (`base`, exact and
 *    retroactive; `receipt`, one-shot, for the deep-merged JSON configs whose
 *    base is not upstream's content), and `null` is undetermined, never "no".
 *    See `classifyHeldStaleness` in lib/sync-divergence.mjs.
 *
 * ## Deliberately NOT in it
 *
 * Per-file hashes. That is the manifest's job, it would be 751 lines of noise
 * in every review, and duplicating it here would create a second spelling of
 * the ownership record — the drift this repo keeps paying for.
 *
 * @module scripts/lib/sync-receipt
 */

import { SYNC_RECEIPT_PATH } from './bundle-generated-stores.mjs';

/** Where the receipt lives, relative to the consumer root. */
export const RECEIPT_PATH = SYNC_RECEIPT_PATH;

/** Bump when a field's MEANING changes, so a reader can refuse a shape it cannot judge. */
export const RECEIPT_VERSION = 2;

/**
 * How many sync entries the file retains, newest first.
 *
 * Bounded because it is read in diffs and a fresh install's entry carries ~750
 * paths. Ten covers the window this exists for — several agent sessions against
 * one checkout between two human commits — while a steady-state entry (0
 * created, a handful updated) costs a few lines. Entries leave by AGE, which is
 * a property of the file rather than of whoever synced last, and
 * `olderSyncsDropped` says so out loud so a reader never mistakes the window for
 * the whole history.
 */
export const RECEIPT_HISTORY_LIMIT = 10;

/** A one-line explanation IN the artifact, for the reader meeting it in a diff. */
const NOTE = 'Written by the claude-engineering-skills sync. Committed on purpose: it is the only '
  + 'in-repo record that a sync ran and what it touched (scripts/.sync-manifest.json is gitignored). '
  + 'recentSyncs is append-only, newest first: entry 0 is the latest sync, and older entries may be '
  + 'runs from other sessions that are not committed yet. Declare deliberate divergence in '
  + '.sync-overrides.json; do not hand-edit this file.';

/**
 * Build ONE sync's entry. PURE.
 *
 * Every list is sorted, so two syncs that touched the same set produce
 * byte-identical entries and the diff shows only what actually moved.
 *
 * @param {object} input
 * @param {string} input.syncedAt — ISO timestamp
 * @param {{repo: string, branch: string|null, commitSha: string|null, sourceDirty: boolean|null}} input.source
 * @param {string[]} input.created
 * @param {string[]} input.updated
 * @param {string[]} input.gcDeleted
 * @param {Array<{path: string, reason: string, upstreamSha: string,
 *   upstreamMoved: boolean|null, upstreamMovedBasis: 'base'|'receipt'}>} input.overridesHeld
 * @param {Array<{path: string, reason: string}>} input.divergedOverwritten
 * @param {Array<{path: string, reason: string}>} input.divergenceRefused
 * @param {Array<{path: string, action: 'remove-block'|'delete-file'}>} [input.legacyRetired]
 *   — consumer files the sync EDITED to retire a legacy block it once wrote
 *   (`sync-legacy-copilot-block.mjs`). Not `updated` (those are upstream bytes
 *   the manifest tracks) nor `gcDeleted` (manifest-owned files): the file is the
 *   consumer's, and only the span we can prove we wrote was removed.
 * @param {Array<{path: string, slot: string, from: string, fragmentSha: string, anchorHeading: string|null, anchorMoved: boolean}>} [input.blocksApplied]
 * @param {Array<{path: string, slot: string|null, code: string}>} [input.blockErrors]
 * @param {number} input.unchanged
 * @returns {object}
 */
export function buildReceiptEntry({
  syncedAt, source, created = [], updated = [], gcDeleted = [],
  overridesHeld = [], divergedOverwritten = [], divergenceRefused = [], legacyRetired = [], retiredHeld = [], blocksApplied = [], blockErrors = [], released = [], unchanged = 0,
}) {
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {
    syncedAt,
    source: {
      repo: source?.repo ?? null,
      branch: source?.branch ?? null,
      commitSha: source?.commitSha ?? null,
      // `null` means "not determined" and must never read as clean — the same
      // contract `buildConsumerManifest` holds for this field.
      sourceDirty: typeof source?.sourceDirty === 'boolean' ? source.sourceDirty : null,
    },
    counts: {
      created: created.length,
      updated: updated.length,
      unchanged,
      gcDeleted: gcDeleted.length,
      overridesHeld: overridesHeld.length,
      divergedOverwritten: divergedOverwritten.length,
      divergenceRefused: divergenceRefused.length,
      legacyRetired: legacyRetired.length,
      blocksApplied: blocksApplied.length,
      blockErrors: blockErrors.length,
    },
    created: [...created].sort(),
    updated: [...updated].sort(),
    gcDeleted: [...gcDeleted].sort(),
    overridesHeld: [...overridesHeld].sort(byPath),
    divergedOverwritten: [...divergedOverwritten].sort(byPath),
    // Paths the sync REFUSED to write because they carry consumer changes.
    // Recorded because a partial sync is a state a reviewer must be able to see
    // from the repo alone: these destinations are deliberately behind upstream.
    divergenceRefused: [...divergenceRefused].sort(byPath),
    // Consumer files edited to retire a legacy block (upstream report
    // aac80849): a sync that changes a tracked consumer file must say so here,
    // or the change reaches `git status` with nothing attributing it.
    legacyRetired: [...legacyRetired].sort(byPath),
    // Tooling files upstream RETIRED that the consumer had edited, so gc HELD them instead of deleting (`--overwrite-diverged`
    // deletes). Standing state, so a repeat of the same list is not a reason to write a new entry.
    retiredHeld: [...retiredHeld].sort(),
    // Block holds (docs/plans/sync-skill-block-holds.md): a (path, slot) is recorded only when the bytes on disk AFTER the run carry
    // that block (written, or unchanged and already carrying it), never for a refused, failed or held file. Standing state, like
    // overridesHeld: the newest entry that records a path is what adoptionState and anchorMoved read.
    blocksApplied: [...blocksApplied].sort(bySlot),
    // Every slot or declaration error, so a consumer CI check can fail on the committed record alone.
    blockErrors: [...blockErrors].sort(bySlot),
    // Paths once held whole and now confirmed equal to upstream: they supersede the older overridesHeld record.
    released: [...released].sort(),
  };
}

const bySlot = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : String(a.slot ?? '') < String(b.slot ?? '') ? -1 : String(a.slot ?? '') > String(b.slot ?? '') ? 1 : 0);

/** An entry is anything carrying the one field every reader keys on. */
const looksLikeEntry = (e) => !!e && typeof e === 'object' && !Array.isArray(e)
  && typeof e.syncedAt === 'string';

/**
 * Normalise a parsed receipt file into entries, newest first.
 *
 * Four statuses, and the difference between the last two is the whole point:
 *
 *   - `absent`      — no file. Write freely.
 *   - `ok`          — understood; `entries` is the history to prepend onto. A
 *                     v1 single object normalises to ONE entry, so upgrading a
 *                     consumer PRESERVES the record it already had instead of
 *                     spending it on the migration.
 *   - `unreadable`  — present but conveys nothing (corrupt JSON, no entries).
 *                     Nothing can be lost by rewriting it.
 *   - `unsupported` — a FUTURE version, holding a record this code cannot
 *                     merge. The caller must decline to write rather than
 *                     replace a newer bundle's history with an older shape.
 *
 * @param {unknown} raw — the parsed file contents, or null/undefined when absent
 * @returns {{status: 'absent'|'ok'|'unreadable'|'unsupported', entries: object[], dropped: number, version: number|null}}
 */
export function readSyncReceipt(raw) {
  if (raw === null || raw === undefined) {
    return { status: 'absent', entries: [], dropped: 0, version: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'unreadable', entries: [], dropped: 0, version: null };
  }
  const version = typeof raw.version === 'number' ? raw.version : null;
  if (version !== null && version > RECEIPT_VERSION) {
    return { status: 'unsupported', entries: [], dropped: 0, version };
  }
  if (version === RECEIPT_VERSION) {
    const entries = Array.isArray(raw.recentSyncs) ? raw.recentSyncs.filter(looksLikeEntry) : [];
    const dropped = Number.isInteger(raw.olderSyncsDropped) && raw.olderSyncsDropped >= 0
      ? raw.olderSyncsDropped
      : 0;
    return entries.length > 0
      ? { status: 'ok', entries, dropped, version }
      : { status: 'unreadable', entries: [], dropped, version };
  }
  // v1 — or an unversioned object from some earlier hand: one entry.
  if (looksLikeEntry(raw)) {
    const { version: _version, _note: _note2, ...entry } = raw;
    return { status: 'ok', entries: [entry], dropped: 0, version };
  }
  return { status: 'unreadable', entries: [], dropped: 0, version };
}

/**
 * PURE. Is this receipt a well-formed ledger whose newest entry is the sync
 * that produced this checkout's tooling?
 *
 * The consumer-side verifier's question (gate 2B, upstream fc843d6b). The file
 * is append-only and merged BY DESIGN — two concurrent sync PRs both prepend, and
 * the right conflict resolution is a union of both sides' `recentSyncs` — so its
 * bytes cannot be pinned to what any one sync wrote. Its STRUCTURE can:
 *
 *   1. a v2 object (a FUTURE version is reported as unjudgeable, not corrupt);
 *   2. `recentSyncs` non-empty and within `limit`;
 *   3. `olderSyncsDropped` a non-negative integer;
 *   4. every entry an entry, with a parseable `syncedAt` and a string-or-null sha;
 *   5. entry 0 is `expectedCommitSha` — this checkout's sync is the newest record;
 *   6. newest-first;
 *   7. no entry twice (a merge that kept the shared ancestry from both sides).
 *
 * Deliberately STRICT, unlike `readSyncReceipt`: that reader is lenient because a
 * writer must never clobber history it half-understands; a verifier that
 * forgave a malformed entry would pass the very file it exists to reject. Every
 * violated rule is listed, so one run says everything that is wrong.
 *
 * "Subset of both histories" is not checked — it needs git history, and the
 * rules above are what a correct merge guarantees and an incorrect one breaks.
 *
 * @param {unknown} raw — the parsed file, or its text
 * @param {string} expectedCommitSha — the manifest's `commitSha` for this checkout
 * @param {{limit?: number}} [opts]
 * @returns {{ok: boolean, problems: string[], entries: number}}
 */
export function verifyReceiptStructure(raw, expectedCommitSha, { limit = RECEIPT_HISTORY_LIMIT } = {}) {
  if (typeof raw === 'string') {
    // The file's TEXT is accepted too, so a parse failure is one more finding
    // rather than a throw the caller has to remember to catch.
    try { raw = JSON.parse(raw); } catch (err) { return { ok: false, problems: [`receipt is not valid JSON: ${err.message}`], entries: 0 }; }
  }
  const problems = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, problems: ['receipt is not a JSON object'], entries: 0 };
  }
  if (typeof raw.version === 'number' && raw.version > RECEIPT_VERSION) {
    return { ok: false, problems: [`receipt is version ${raw.version}, newer than this bundle's v${RECEIPT_VERSION} — it cannot be judged here; re-sync from a current bundle`], entries: 0 };
  }
  if (raw.version !== RECEIPT_VERSION) problems.push(`version is ${JSON.stringify(raw.version)}, expected ${RECEIPT_VERSION}`);
  if (!Number.isInteger(raw.olderSyncsDropped) || raw.olderSyncsDropped < 0) {
    problems.push(`olderSyncsDropped is ${JSON.stringify(raw.olderSyncsDropped)}, expected a non-negative integer`);
  }
  const list = Array.isArray(raw.recentSyncs) ? raw.recentSyncs : null;
  if (!list || list.length === 0) {
    problems.push('recentSyncs is missing or empty');
    return { ok: false, problems, entries: 0 };
  }
  if (list.length > limit) problems.push(`recentSyncs holds ${list.length} entries, over the history limit of ${limit}`);

  const seen = new Set();
  let prevTime = Infinity;
  list.forEach((e, i) => {
    const sha = e?.source?.commitSha;
    const time = looksLikeEntry(e) ? Date.parse(e.syncedAt) : NaN;
    if (Number.isNaN(time) || !(typeof sha === 'string' || sha === null)) {
      problems.push(`recentSyncs[${i}] is not a well-formed entry (needs a parseable syncedAt and a source.commitSha)`);
      return;
    }
    if (time > prevTime) problems.push(`recentSyncs[${i}] (${e.syncedAt}) is newer than the entry before it — not newest-first`);
    prevTime = time;
    const key = `${e.syncedAt}\0${sha}`;
    if (seen.has(key)) problems.push(`recentSyncs[${i}] is a duplicate of an earlier entry (${e.syncedAt}, ${sha})`);
    seen.add(key);
  });

  const head = list[0]?.source?.commitSha ?? null;
  if (head !== expectedCommitSha) {
    problems.push(`recentSyncs[0] is the sync of ${head}, but this checkout's tooling came from ${expectedCommitSha} `
      + '— the newest recorded sync is not the one on disk; re-sync, or the receipt was merged from a sync this checkout never received');
  }
  return { ok: problems.length === 0, problems, entries: list.length };
}

/** The newest recorded sync, or null — i.e. "what did the last sync do". */
export function latestReceiptEntry(readResult) {
  return readResult?.entries?.[0] ?? null;
}

/**
 * PURE. Would this sync move the consumer BACKWARDS — writing bytes from a
 * commit the consumer has already moved past?
 *
 * The incident (2026-09-07). The sync runs from the pre-push hook, against
 * `$REPO_ROOT` — the pushing worktree's OWN tree — and git runs a pre-push hook
 * BEFORE the remote accepts anything. So a push that is rejected, abandoned, or
 * simply made from a stale worktree still rewrites every consumer, from whatever
 * tree that session happens to be holding. Measured: a fix delivered to three
 * consumers at 08:45 was overwritten at 10:48 by a session pushing from a tree
 * that predated it; that push never landed (origin/main did not move) but the
 * sync side-effect had already fired, and all three consumers silently went back
 * to the broken code. Nothing detected it — each consumer's own receipt recorded
 * the rollback as an ordinary successful sync, because a receipt says what a sync
 * DID, never whether it should have.
 *
 * **Strict ancestry is the whole predicate, and the narrowness is deliberate.**
 * Only "the incoming commit is an ancestor of what the consumer already has" is
 * unambiguously a rollback; there is no legitimate sync with that shape. DIVERGENT
 * sources are explicitly allowed through — two sessions syncing from two feature
 * branches is the normal state of this repo, and neither is an ancestor of the
 * other, so a "must be a descendant" rule would break everyday work while catching
 * nothing extra.
 *
 * Every can't-tell answers `null` (not a rollback), never a refusal: no prior
 * receipt, a receipt from another machine whose sha is not in this checkout, a
 * source with no git identity at all. An unknown is not a yes — the same rule the
 * `overridesHeld` reader above already follows, and the direction that matters,
 * since a false refusal stops a legitimate delivery.
 *
 * @param {object|null} priorEntry — from `latestReceiptEntry`
 * @param {string|null} incomingSha — the sha this sync is about to stamp
 * @param {(ancestor: string, descendant: string) => 'yes'|'no'|'unknown'} ancestry
 *   — injected so this stays pure and directly testable; production passes a
 *   `git merge-base --is-ancestor` oracle. It must answer `unknown` rather than
 *   `no` when git could not be run, or this function inherits the exit-code trap
 *   that `worktree-identity.mjs` documents.
 * @returns {null | {recordedSha: string, incomingSha: string, recordedAt: string|null}}
 */
export function detectSourceRollback(priorEntry, incomingSha, ancestry) {
  if (!priorEntry || typeof priorEntry !== 'object') return null;
  const recordedSha = priorEntry.source?.commitSha;
  if (typeof recordedSha !== 'string' || recordedSha === '') return null;
  if (typeof incomingSha !== 'string' || incomingSha === '') return null;
  // Re-syncing the same commit is idempotent, not a regression.
  if (recordedSha === incomingSha) return null;
  if (ancestry(incomingSha, recordedSha) !== 'yes') return null;
  return {
    recordedSha,
    incomingSha,
    recordedAt: typeof priorEntry.syncedAt === 'string' ? priorEntry.syncedAt : null,
  };
}

/**
 * Should this sync be recorded?
 *
 * Two conditions, and the first is the load-bearing one:
 *
 *   1. the run PROPAGATED something — then the timestamp is the fact being
 *      recorded, and it is written even when the touched set is identical to
 *      last time's (syncing the same file twice is two events, not one);
 *   2. otherwise, only when the entry would differ from the newest one already
 *      on record — so a no-op sync does not re-dirty a tracked file, which is
 *      the churn the generated-artifact policy exists to prevent.
 *
 * `syncedAt` and the source stamp are excluded from (2)'s comparison for that
 * reason: on a no-op run they are the only things that move, and they are
 * describing nothing.
 *
 * @param {object|null} prevEntry — the newest entry already on record
 * @param {object} nextEntry
 * @returns {boolean}
 */
export function receiptShouldWrite(prevEntry, nextEntry) {
  const c = nextEntry.counts || {};
  const propagated = (c.created || 0) + (c.updated || 0)
    + (c.gcDeleted || 0) + (c.divergedOverwritten || 0) + (c.legacyRetired || 0)
    + (nextEntry.released?.length || 0);
  if (propagated > 0) return true;
  if (!prevEntry || typeof prevEntry !== 'object') return true;
  const strip = (r) => JSON.stringify({
    created: r.created,
    updated: r.updated,
    gcDeleted: r.gcDeleted,
    overridesHeld: r.overridesHeld,
    divergedOverwritten: r.divergedOverwritten,
    divergenceRefused: r.divergenceRefused,
    legacyRetired: r.legacyRetired ?? [],
    retiredHeld: r.retiredHeld ?? [],
    blocksApplied: r.blocksApplied ?? [],
    blockErrors: r.blockErrors ?? [],
  });
  return strip(prevEntry) !== strip(nextEntry);
}

/**
 * Compose the file body: the new entry prepended to the retained history.
 *
 * @param {{entries: object[], dropped: number}|null} prior — from `readSyncReceipt`
 * @param {object} entry — from `buildReceiptEntry`
 * @param {number} [limit]
 * @returns {object}
 */
export function appendReceiptEntry(prior, entry, limit = RECEIPT_HISTORY_LIMIT) {
  const all = [entry, ...(prior?.entries ?? [])];
  const retained = all.slice(0, Math.max(1, limit));
  return {
    version: RECEIPT_VERSION,
    _note: NOTE,
    olderSyncsDropped: (prior?.dropped ?? 0) + (all.length - retained.length),
    recentSyncs: retained,
  };
}

/** Identity of one receipt entry: its COMPLETE content, so an in-place edit of any field reads as a different entry. */
const entryKey = (e) => JSON.stringify(e ?? null);
const entryLabel = (e) => `${e?.syncedAt ?? '?'}@${String(e?.source?.commitSha ?? '?').slice(0, 7)}`;

/**
 * Commit a sync's receipt entry onto the record that is on disk NOW (debts
 * d6003d6472e6, ad2fd650d8bd; plan docs/plans/sync-to-repos-debt-cluster.md §2 D).
 *
 * The receipt used to be read once, before the copy loop, and rewritten from that
 * snapshot at the end — so anything that changed it in between was overwritten,
 * and a failed write was only logged although the rollback guard reads the latest
 * entry. Every cooperating writer is this CLI, serialised by the per-consumer
 * lock, so the only way the file can change under a run is an UNSUPPORTED
 * external modification (a `git checkout`/`merge`/`pull` of this tracked file in
 * the consumer). That is detected and disclosed here, never claimed prevented:
 * Node has no compare-and-rename, so the window between the re-read and the
 * rename is not closed.
 *
 * PURE: the caller injects the read and the write.
 *
 * Outcomes (`error` says whether the caller must count a TARGET ERROR):
 *   written     no change since the start snapshot; appended
 *   merged      changed, but every start entry is still present; appended onto the fresh record   (error)
 *   unchanged   nothing worth recording
 *   unsupported the record is from a NEWER bundle; not touched                                       (no error: as before)
 *   declined    the fresh record is unreadable/malformed, or lost an entry the run started with     (error)
 *   failed      the write itself failed                                                              (error)
 *
 * @param {object} args
 * @param {{entries: object[]}} args.start     `readSyncReceipt` of what the run began with
 * @param {object} args.entry                  from `buildReceiptEntry`
 * @param {() => {state: string, json?: any, message?: string, reason?: string, code?: string|null}} args.read  fresh read (consumer-io JSON states)
 * @param {(text: string) => void} args.write
 * @returns {{outcome: 'written'|'merged'|'unchanged'|'unsupported'|'declined'|'failed', error: boolean, reason?: string, receipt?: object, kept?: number}}
 */
export function commitReceipt({ start, entry, read, write }) {
  const fresh = read();
  if (fresh.state !== 'absent' && fresh.state !== 'present') {
    return { outcome: 'declined', error: true, reason: `${RECEIPT_PATH} is ${fresh.state} at commit (${fresh.message ?? fresh.reason ?? fresh.code}); nothing written` };
  }
  const base = readSyncReceipt(fresh.state === 'present' ? fresh.json : null);
  if (base.status === 'unsupported') return { outcome: 'unsupported', error: false, reason: `version ${base.version}`, version: base.version };
  if (base.status === 'unreadable') return { outcome: 'declined', error: true, reason: `${RECEIPT_PATH} is not a receipt at commit; nothing written` };
  const freshKeys = new Set(base.entries.map(entryKey));
  const missing = (start?.entries ?? []).filter((e) => !freshKeys.has(entryKey(e)));
  if (missing.length) {
    return {
      outcome: 'declined', error: true,
      reason: `${RECEIPT_PATH} lost ${missing.length} entr${missing.length === 1 ? 'y' : 'ies'} this run started with `
        + `(${missing.map(entryLabel).join(', ')}, or edited in place) — probably a git checkout/merge of the file during the run; nothing written, so neither history is overwritten`,
    };
  }
  const changed = base.entries.length !== (start?.entries ?? []).length || base.entries.some((e, i) => entryKey(e) !== entryKey(start.entries[i]));
  if (!receiptShouldWrite(latestReceiptEntry(base), entry)) return { outcome: 'unchanged', error: false };
  const receipt = appendReceiptEntry(base, entry);
  try { write(JSON.stringify(receipt, null, 2) + '\n'); } catch (err) {
    return { outcome: 'failed', error: true, reason: `${RECEIPT_PATH} write failed: ${String(err?.message ?? err).slice(0, 100)}` };
  }
  return changed
    ? { outcome: 'merged', error: true, receipt, kept: receipt.recentSyncs.length - 1,
      reason: `${RECEIPT_PATH} changed outside this sync during the run (a git operation on the consumer?) — merged onto the current record; re-run sync to re-validate` }
    : { outcome: 'written', error: false, receipt, kept: receipt.recentSyncs.length - 1 };
}
