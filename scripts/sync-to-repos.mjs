#!/usr/bin/env node
/**
 * @fileoverview Sync canonical audit-loop scripts + SKILL.md files from this
 * source repo to consumer repos (wine-cellar-app, ai-organiser).
 *
 * Sync is one-directional: source (claude-audit-loop) → targets.
 * Files that don't exist in the target are created; existing files are overwritten.
 * Wine-cellar-app-specific or ai-organiser-specific scripts are never touched.
 *
 * Usage:
 *   node scripts/sync-to-repos.mjs               # sync all repos
 *   node scripts/sync-to-repos.mjs --dry-run      # show what would change, no writes
 *   node scripts/sync-to-repos.mjs --target wine  # sync wine-cellar-app only
 *   node scripts/sync-to-repos.mjs --target ai    # sync ai-organiser only
 */

import './lib/help-guard-run.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from './lib/child-process.mjs';
import { ensureAuditDeps } from './lib/install/deps.mjs';
import { reportDeclaredBundleDeps } from './lib/install/bundle-deps.mjs';
import {
  CONSUMER_REPOS, resolveAdHocTarget, canonicaliseRegistryTarget, localRegistryStatus,
} from './lib/consumer-repos.mjs';
import {
  writeManifest, detectOwnershipRegression, getGitMeta, buildConsumerManifest, listDirtyPaths,
  findUndeliveredEntries, patchManifestWithExtraHashes,
} from './lib/sync-manifest.mjs';
import { buildOwnedSidecar, OWNED_SIDECAR_RELATIVE_PATH } from './lib/sync-owned-sidecar.mjs';
import { assertRepoRoot } from './lib/assert-repo-root.mjs';
import { sourceRelToDestRel, isCoOwnedJsonDest, LAYOUT_CONSTANTS } from './lib/sync-path-map.mjs';
import { buildOwnedSourceTails } from './lib/sync-rewriter.mjs';
import { BANNER_BODY } from './lib/sync-banner.mjs';
import { describeEvidence } from './lib/sync-ownership.mjs';
import { updateManagedBlock, parseGitignoreState } from './lib/sync-gitignore.mjs';
import { beginJournal, applyManagedBlock } from './lib/sync-managed-write.mjs';
import {
  BASE_STATE, ACTION, classifyAgainstBase, decideAction, describeReason, readDivergenceVcs, createPriorUpstreamResolver,
  eolInsensitiveEqual, formatRefusalReport,
  isSyncBookkeeping, classifyHeldStaleness,
} from './lib/sync-divergence.mjs';
import { guardOpenSyncPr } from './lib/sync-open-predecessor.mjs';
import { syncPrOracleForTarget, recheckClosedPrAdoption, overwriteReceiptEntry } from './lib/sync-pr-state.mjs';
import {
  OVERRIDES_PATH, loadOverrides, matchOverride, renderGitignoreExtras,
} from './lib/sync-overrides.mjs';
import {
  RECEIPT_PATH, RECEIPT_VERSION, buildReceiptEntry, readSyncReceipt, latestReceiptEntry, commitReceipt,
} from './lib/sync-receipt.mjs';
import { readConsumerFile, readConsumerJson, writeConsumerFile, removeConsumerFile, acquireConsumerLock, hashConsumerFile } from './lib/sync-consumer-io.mjs';
import { renderOutbound, decideUnmanifested } from './lib/sync-outbound.mjs';
import { createBlockRun } from './lib/sync-block-run.mjs';
import { createConfirmPrompt } from './lib/sync-prompt.mjs';
import { describeSafeToCommit } from './lib/sync-status.mjs';
import { describeUnmeasuredTargets, enforceBaseLagForTarget } from './lib/sync-base-lag.mjs';
import { describeRunSummary, circularHydrateEntry, createRefusalTally, syncExitCode } from './lib/sync-run-summary.mjs';
import { createGitAncestry, planRollbackResponse, rollbackAgainstStamps, manifestStamp } from './lib/sync-rollback-guard.mjs';
import { untrackNewlyIgnored } from './lib/sync-untrack.mjs';
import { hookEpilogueLines } from './lib/prepush-hook-version.mjs';
import { computeEolPins, renderEolPinLines } from './lib/sync-eol-pins.mjs';
import { getGitLocalEnvVarNames } from './lib/git-env-sanitize.mjs';
import { planGarbageCollection, executeGarbageCollection, renderGcReport, retiredForReceipt, selectManifestBases, countCitations, carriedForFailedDeletions, mayStillExist, SYNC_RUN_ARTIFACTS } from './lib/sync-gc.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { inspectLegacySurfaces, describeLegacySurfaces } from './lib/install/legacy-surfaces.mjs';
import { retireLegacyCopilotBlock } from './lib/sync-legacy-copilot-block.mjs';
import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import { parseSyncArgv, selectTargets, KNOWN_FLAGS } from './lib/sync-argv.mjs';
import {
  compareSkillSurfaces, listSurfaceNames, classifyOrphans, LIVE_SURFACE, SHADOWING_SURFACES,
} from './lib/skill-surface-identity.mjs';
import { lintSkillTree } from './lib/skill-frontmatter-layout.mjs';
// Reused rather than re-parsed: env-setting owns .env key resolution (dotenv's
// last-wins semantics included), and it is pure — the caller supplies the text.
import { resolveEnvValue } from './lib/env-setting.mjs';
// The bundle inventory has ONE owner (lib/sync-inventory.mjs); this CLI declares no inventory list of its own.
import { bundleForRepo, versionContractBundle, readSource, realMissingDeps, describeUntrackedMigrations } from './lib/sync-inventory.mjs';
import { planRootMcp } from './lib/sync-mcp-optin.mjs'; import { consumerLeaseHold } from './lib/fleet/consumer-hold.mjs';

// Ownership comparand only: a source that cannot be read proves nothing, so it maps to null (the destination stays a collision);
// only ENOENT is silent. Bundle RESOLUTION never does this (lib/sync-inventory.mjs `readSource` throws).
const readSourceOrNull = (rel) => { try { return readSource(rel); } catch (err) { if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') console.log(`  warn  ${err.message}`); return null; } };

// `.audit/` is OURS, entirely — the directory name is our invention and only
// our tooling writes there (~30 distinct named paths, plus every skill
// invocation's `--out .audit/<session>-…` artifacts: transcripts, ledgers,
// patches, stderr logs). So the honest rule is the DIRECTORY, not a list of
// filenames.
//
// It used to be a filename enumeration, and that could not work: this repo's
// OWN `.gitignore` had grown to ~44 `.audit/…` patterns while the consumer
// block carried 2 — two divergent, both-incomplete descriptions of one set.
// Consumers nagged about whichever artifact nobody had thought to add yet
// (`plan-fp-patterns.json` was the one that surfaced it). Enumerating a set
// that grows every time a skill writes a new output file is a treadmill, and
// losing that race is silent.
//
// Contrast `.audit-loop/`, PRECISE below: consumers TRACK its migrations. And `.audit/*`, not
// `.audit/`: git cannot re-include under an excluded dir, so a consumer committing its debt ledger
// opts in with gitignoreExtra `!.audit/tech-debt/` (docs/plans/debt-ledger-per-entry-files.md §2.6).
const MANAGED_IGNORE_PATTERNS = [
  // Generated ephemera our synced tooling produces in consumers (Category A;
  // never committed). Precise paths — NOT blanket dirs — because `dashboard/`
  // and `logs/` are names a consumer plausibly owns too. `.audit/` below is the
  // opposite case and is treated accordingly.
  'dashboard/index.html',
  'dashboard/telemetry.html',
  '.brainstorm/',
  '.skills-fit-check.json',
  // Repo-local scratch for class-2 temp artifacts (`scratchPath()` in
  // lib/temp-paths.mjs — see the temp-file rule in AGENTS.md "Code Style").
  // Self-provisioning: the synced tooling writes here in EVERY consumer, so the
  // ignore has to travel with it rather than rely on each consumer having
  // thought to add it. Precise dir, not `.claude/` — consumers own that tree.
  '.claude/tmp/',
  'logs/mcp-*.log',
  'logs/mcp-*.log.gz',
  '.audit/*',                         // ALL audit-loop runtime output (see above)
  // The local audit cache. THIS repo has gitignored it since the directory
  // existed (`.gitignore` line 69) and the synced tooling writes it in every
  // consumer, but it was never in the block — so a consumer that added the line
  // itself, INSIDE our fence, had it deleted again on the next sync (observed
  // 2026-08-29, report 5b1a121e). A runtime output our own tooling produces
  // belongs in the block that self-provisions ignores for our runtime outputs.
  '.audit-loop/cache/',
  '.audit-loop/*-observed.json',      // domain-deps / nav-graph / visual observed envelopes
  '.audit-loop/*-verify-result.json', // nav-audit / visual-audit --verify results
  '.audit-loop/*-drift-ledger.json',  // nav / visual local drift caches
  '.audit-loop/arm-eval-toggle.json', // per-repo experiment toggle (operator state, timestamped)
  '.audit-loop/last-maintenance.json', // local weekly-maintenance heartbeat (timestamped, regenerated per run)
  '.audit-loop/last-maintenance.log', // backgrounded opportunistic-run output (round-4 Gemini gate G2 fix)
  '.audit-loop/.maintenance.lock', // single-instance lock (round-4 Gemini gate G2 fix)
  // The rendered architecture map is Category A (this source repo gitignored it
  // 2026-07-20): it renders from the CLOUD symbol_index with a timestamp + commit
  // sha + refresh_id header and 33 LLM-written domain summaries, so two renders of
  // one commit are never byte-identical — every `arch:render` is a large
  // non-deterministic diff carrying no information. Ignore-only (safe: a gitignore
  // rule never touches an already-tracked file); deliberately NOT added to the
  // destructive UNTRACK_PATTERNS below — a consumer that already tracks it must be
  // untracked by an explicit per-repo human decision, never silently on sync.
  'docs/architecture-map.md',
  // The consumer sync manifest — Feature B of docs/plans/sync-ownership-from-content.md,
  // deferred there ("leave it tracked for now; revisit if the churn proves annoying,
  // and verify Gates 2A/6 first"). Both preconditions are now met: it re-dirties on
  // every sync (timestamp + commitSha), and sync-isolation-verify Gates 2A (only
  // checks scripts/.claude-skills/) and 6 (reads manifest.layout from disk) neither
  // assert it is TRACKED — the verifier reads the manifest from disk, regenerated by
  // every sync. Ownership no longer depends on it (moved to content-derived banners),
  // and tracking is precisely what exposed it to the merge-divergence footgun. Ignore-
  // only, NOT in UNTRACK_PATTERNS: an already-tracking consumer is untracked by an
  // explicit per-repo decision, never silently on sync (this was committed by DESIGN,
  // not by mistake). The SOURCE repo already gitignores its own copy.
  'scripts/.sync-manifest.json',
  // arm-eval session/worksheet exports. In THIS source repo docs/arm-eval/sessions/
  // is a *tracked* auditable experiment record; in a CONSUMER these are just local
  // runtime exports (the authoritative capture is the cloud arm_eval_* tables), so
  // they must be ignored or they nag as untracked. Flat-file globs (files are
  // timestamp-named directly under each dir) so git AND the untrack matcher — which
  // supports single-segment `*` only, no trailing-`/` dir markers — both handle them.
  'docs/arm-eval/sessions/*',
  'docs/arm-eval/worksheets/*',
];

// The allow-list for the post-sync self-heal, which runs `git rm --cached`.
// DELIBERATELY NARROW, and deliberately NOT the same list as the ignore block
// above — they are two different contracts that merely used to share a value:
//
//   ignore  = "don't nag about this"        — safe to be broad; a .gitignore
//             rule has no effect on an already-tracked file, so widening it
//             can't destroy anything.
//   untrack = "remove this from the index"  — DESTRUCTIVE, and it acts on
//             exactly the already-tracked files the ignore rule cannot touch.
//
// Widening them together is what makes broadening dangerous. Verified: a
// consumer TRACKS 8 committed files under `.audit/` (persona session captures,
// `tech-debt.json`) — deliberately kept records, not runtime churn. Had this
// list inherited the blanket `.audit/`, the next sync would have silently
// `git rm --cached`-ed all 8. Untracking someone's committed data is not sync
// bookkeeping; it needs an explicit human decision, per-file.
//
// So: add an entry here ONLY for an artifact that is unambiguously ours AND
// was demonstrably committed by mistake. Never mirror the ignore list.
const UNTRACK_PATTERNS = [
  '.audit/cache-metrics.jsonl',       // openai-audit.mjs cache hit-rate log
  '.audit/tiered-shadow-log.jsonl',   // tiered-recall shadow-validation log
  '.audit-loop/*-observed.json',
  '.audit-loop/*-verify-result.json',
  '.audit-loop/*-drift-ledger.json',
  '.audit-loop/arm-eval-toggle.json',
  '.audit-loop/last-maintenance.json',
  '.audit-loop/last-maintenance.log',
  '.audit-loop/.maintenance.lock',
  'dashboard/index.html',
  'dashboard/telemetry.html',
  '.skills-fit-check.json',
  'docs/arm-eval/sessions/*',
  'docs/arm-eval/worksheets/*',
];

// One parse of the command line (lib/sync-argv.mjs): a flag with no usable value is an ERROR, never an
// absent flag. Never throws, so importing this module for its exports still works; main() reports `.errors`.
const ARGV = parseSyncArgv(process.argv.slice(2));
const DRY_RUN = ARGV.flags.dryRun;
const NO_PROMPT = ARGV.flags.noPrompt;
// Recovery escape hatch for orphaned ownership records: adopt files that sit at
// a destination we intend to write but are absent from the consumer's manifest.
// Deliberately opt-in and never default — the collision guard it relaxes is the
// only thing standing between a sync and a consumer's own file. See the ABORT
// branch below for why an orphan can exist at all.
const ADOPT_ORPHANS = ARGV.flags.adoptOrphans;
// Escape hatch for the divergence guard below. Deliberately a FLAG and not an
// env var: an env var set once in a shell survives into every later run in that
// session, and this is the one control whose whole value is that the operator
// reaffirms it per run. Every path it consumes is named in the output and
// recorded in `.sync-receipt.json`.
const OVERWRITE_DIVERGED = ARGV.flags.overwriteDiverged;

// Consent to ship a bundle OLDER than what a consumer already has. Same shape
// and same reasoning as --overwrite-diverged above: a deliberate rollback is a
// legitimate operation, it is just never the DEFAULT, because the failure it
// guards is silent (see detectSourceRollback).
const ALLOW_ROLLBACK = ARGV.flags.allowRollback;

// The single banner line used as an ownership fingerprint when adopting
// orphans. `BANNER_BODY` is an ARRAY of lines — passing it straight to
// `String.includes` coerces it to a comma-joined string that never matches, so
// every synced file would falsely report "no banner". A safety signal that
// fails toward "suspicious" is still a lying diagnostic; normalise here and
// pin it in tests/sync-ownership-recording.test.mjs.
const BANNER_MARKER = Array.isArray(BANNER_BODY) ? BANNER_BODY[0] : String(BANNER_BODY);

// `--target-path <dir>` — sync into ANY repo, not only a registered one.
//
// This is what makes the bundle distributable: `CONSUMER_REPOS` is the
// maintainer's convenience list ("sync all my repos"), never a gate on who may
// install. `install.mjs` drives this flag; a third party can also call it
// directly. Validation (canonicalisation, containment, eligibility) lives in
// `resolveAdHocTarget`, not here.

// Suppress this run's legacy-surface warning because a PARENT process
// (`install.mjs`) is about to report the same finding and offer to act on it.
// Only the output is suppressed — the inspection still runs — so a direct
// `npm run sync` is unchanged and the parent stays the single voice when it owns
// the interaction.
const QUIET_LEGACY_CHECK = ARGV.flags.quietLegacyCheck;

const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');

// ANSI colours
const G = '\x1b[32m', Y = '\x1b[33m', R = '\x1b[31m', D = '\x1b[2m', X = '\x1b[0m', B = '\x1b[1m';

/**
 * Project a bundle's file list down to the canonical skill-name set that
 * matters for stale-surface shadow detection — verified against the actual
 * shape `buildSkillFiles` above emits (`.claude/skills/<name>/<rel-path>`,
 * forward-slash template literals throughout, never `path.join`; the
 * `[\\/]`-tolerant regex is zero-cost hardening against a future refactor
 * introducing one, not an admission that claim was ever true — see
 * docs/plans/refactor-skill-governance.md round-2 Gemini gate G1).
 *
 * @param {string[]} files
 * @returns {string[]} sorted, de-duplicated skill names
 */
function extractLiveSkillNames(files) {
  const names = new Set();
  for (const f of files) {
    const m = /^\.claude[\\/]skills[\\/]([^\\/]+)[\\/]/.exec(f);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

/**
 * Check one consumer target's on-disk `.github/skills/` against the
 * INTENDED (not post-write-observed) canonical name set this run computed —
 * so detection is identical whether or not `--dry-run` suppresses the
 * actual write (round-2 Gemini gate H1). Read-only by construction: never
 * calls `fs.rmSync`/`fs.writeFileSync`/`fs.unlinkSync` — only warns (§2.1's
 * "detect, don't delete in a repo we don't own" principle).
 *
 * `listSurfaceNamesFn` is an injectable default parameter (round-3 Gemini
 * gate M2) so tests can drive the unreadable-path branch without module
 * mocking.
 *
 * @param {{targetRoot: string, desiredLiveNames: string[], logger?: Console, listSurfaceNamesFn?: typeof listSurfaceNames}} opts
 * @returns {{shadowed: object[], orphans: string[], inspectionError: object|null}}
 */
function inspectTargetSkillSurfaces({
  targetRoot, desiredLiveNames, logger = console, listSurfaceNamesFn = listSurfaceNames,
}) {
  // EVERY shadowing root, not just `.github/skills`. `.agents/skills` joined the
  // set when that install surface was retired, and it was found live in a
  // consumer the same day (a stale `ship/SKILL.md` against the synced one).
  //
  // Ownership is the predicate, not the directory: `desiredLiveNames` is what
  // THIS run deploys, so a consumer's own `.agents/skills/` skills come back as
  // `orphans` (advisory) and never fail their sync. We refuse to claim success
  // when a name WE write is ambiguous; we do not police their content.
  const shadowed = [];
  const orphans = [];
  for (const surface of SHADOWING_SURFACES) {
    const read = listSurfaceNamesFn(targetRoot, surface);
    if (!read.readable) {
      logger.warn(`[stale-skill-surface] cannot inspect ${surface} under ${targetRoot}: ${read.error.message}`);
      return { shadowed: [], orphans: [], inspectionError: read.error };
    }
    const cmp = compareSkillSurfaces({
      staleNames: read.names, liveNames: desiredLiveNames, contentOf: () => null,
      // Resolve both sides on the TARGET's disk, so a plugin that exposes one
      // directory under two roots is an alias rather than an ambiguity we hand
      // back to the operator. Omitted from the day the parameter was added
      // (2026-07-30) until 2026-08-10 — see the ordering note in
      // `compareSkillSurfaces`. A blind caller here would also have reported a
      // fatal shadow for correct plugin wiring the moment a consumer aliased one
      // of OUR names.
      //
      // Unresolvable (a dry run into a target that has no `.claude/skills/<n>`
      // yet) returns null and falls through to the ownership test — the
      // conservative direction, and identical to the pre-existing behaviour.
      realPathOf: (which, name) => {
        const dir = path.join(targetRoot, ...(which === 'live' ? LIVE_SURFACE : surface).split('/'), name);
        try { return fs.realpathSync(dir); } catch { return null; }
      },
    });
    for (const s of cmp.shadowed) shadowed.push({ ...s, surface });
    // Structured, not pre-joined: the renderer groups by surface, and a
    // pre-formatted `<surface>/<name>` string cannot be grouped without
    // re-parsing it. Mirrors how `shadowed` already carries its surface.
    for (const o of cmp.orphans) orphans.push({ surface, name: o });
  }
  if (shadowed.length > 0) {
    logger.warn(
      `[stale-skill-surface] ${targetRoot}: ${shadowed.map(s => `${s.surface}/${s.name}`).join(', ')} — ` +
      `the skills this sync writes are shadowed by another discovered root; ` +
      `see check-stale-skill-surface.mjs --repo ${targetRoot}`,
    );
  }
  // A non-overlapping stale name is not a live shadow, but it is still the
  // exact deprecated debt install-skills.mjs already warns about
  // unconditionally — surface it too (round-3 M1) so this check-site isn't
  // silently narrower than the installer's.
  //
  // Group by the surface the names were actually READ from. This message used
  // to hardcode `STALE_SURFACE` as the containing directory while `orphans`
  // already carried its own `<surface>/` prefix from the loop above, so with
  // two shadowing roots it rendered a path inside the wrong path:
  //
  //   deprecated .github/skills/ contains .agents/skills/use-railway
  //
  // — naming a directory that, in the consumer it fired on, did not exist at
  // all. That is the SAME defect `decideShadowFailure` fixed for the shadowed
  // message forty lines below ("the remedy differs by directory, and with two
  // shadowing roots `shadowed by .github/skills` would have been a wrong
  // instruction half the time"); the orphan message never got the same fix.
  //
  // The wording is corrected too. `cmp.orphans` is "not a name THIS BUNDLE
  // deploys" — it says nothing about whether the consumer's own
  // `.claude/skills/` provides it, and in the live case both orphans DID have
  // a counterpart there. "with no live counterpart today" therefore asserted
  // the opposite of the truth, and hid the real hazard: the same name in two
  // discovered roots, with undefined precedence. Say what the standalone
  // reader's note says instead — it was correct all along.
  if (orphans.length > 0) {
    const bySurface = new Map();
    for (const { surface, name } of orphans) {
      if (!bySurface.has(surface)) bySurface.set(surface, []);
      bySurface.get(surface).push(name);
    }
    // ANSWER THE QUESTION INSTEAD OF ASKING IT BACK.
    //
    // This message used to end "if any also exists in `.claude/skills/`, its
    // precedence is undefined and that is yours to resolve" — the tool handing
    // the operator the check the tool declined to run. It hedged because
    // `desiredLiveNames` is what this bundle DEPLOYS, so it genuinely could not
    // see the target's own `.claude/skills/`.
    //
    // So look. One read of the live surface splits the orphans into the two
    // cases the hedge conflated, and each gets the message that is true of it:
    //
    //   contested — the name IS in `.claude/skills/` and is a DIFFERENT
    //               directory (identity already cleared every alias upstream).
    //               A real ambiguity between two discovered roots, in their
    //               repo, over their own skill. Worth naming; still not ours to
    //               gate on.
    //   theirs    — no live counterpart at all. Simply a skill they keep
    //               elsewhere. Nothing to resolve, so claim nothing.
    //
    // Degrades honestly: if the live surface is unreadable we cannot tell the
    // two apart, and the conditional wording comes back — that is the one case
    // where a hedge is the accurate statement.
    const liveRead = listSurfaceNamesFn(targetRoot, LIVE_SURFACE);
    const liveOnDisk = liveRead.readable ? new Set(liveRead.names) : null;
    for (const [surface, names] of bySurface) {
      const hint = `(see check-stale-skill-surface.mjs --repo ${targetRoot})`;
      // Same classifier the standalone reader uses, so the two cannot drift into
      // giving different advice about one directory — which is how this path came
      // to keep issuing "yours to resolve" for `skills`-CLI copies that the
      // reader had already learned to explain.
      const kind = classifyOrphans({ orphans: names, root: targetRoot, liveNames: liveOnDisk });
      if (kind.toolManaged.length > 0) {
        logger.warn(
          `[stale-skill-surface] ${targetRoot}: ${surface}/ holds ${kind.toolManaged.length} skill(s) managed by ` +
          `the \`skills\` CLI (${kind.toolManaged.join(', ')}) — canonical there, copied per agent root by ` +
          `design. Expected; change the agent set with \`skills add … --agent …\`, never by deleting a copy.`,
        );
      }
      if (kind.contested.length > 0) {
        logger.warn(
          `[stale-skill-surface] ${targetRoot}: ${surface}/ holds ${kind.contested.length} skill(s) this bundle ` +
          `does not deploy (${kind.contested.join(', ')}) that ALSO exist as a separate directory in ` +
          `${LIVE_SURFACE}/ — precedence between those two is undefined; not gated here, but yours to ` +
          `resolve ${hint}`,
        );
      }
      if (kind.theirs.length > 0) {
        logger.warn(
          `[stale-skill-surface] ${targetRoot}: ${surface}/ holds ${kind.theirs.length} skill(s) this bundle does ` +
          `not deploy (${kind.theirs.join(', ')}) — no counterpart in ${LIVE_SURFACE}/, so nothing we write is ` +
          `shadowed ${hint}`,
        );
      }
      if (kind.undetermined.length > 0) {
        logger.warn(
          `[stale-skill-surface] ${targetRoot}: ${surface}/ holds ${kind.undetermined.length} skill(s) this ` +
          `bundle does not deploy (${kind.undetermined.join(', ')}); ${LIVE_SURFACE}/ could not be read, so ` +
          `whether any is also there is unknown ${hint}`,
        );
      }
    }
  }
  return { shadowed, orphans, inspectionError: null };
}

/**
 * Turn an `inspectTargetSkillSurfaces` result into a fail-this-repo decision
 * — extracted as a pure function (audit-code round-1 H7) so the "a genuine
 * shadow must not be reported as a successful sync" contract is testable in
 * isolation, the same way `decideStaleSurfaceExit` in
 * check-stale-skill-surface.mjs already is. An orphan (no live counterpart)
 * is advisory only and does not fail the sync — only an actual shadow does,
 * since only a shadow means the fresh write this run just made is
 * unreachable behind the stale copy.
 *
 * **Gemini gate round-2 shadow finding #2 (real bug, fixed)**: an unreadable
 * stale surface produces `{shadowed: [], inspectionError: {...}}` from
 * `inspectTargetSkillSurfaces` — checking only `shadowed.length` treated
 * that exactly like a genuinely-clean target, so sync reported SUCCESS for
 * a repo whose `.github/skills/` could not even be inspected. This is the
 * identical false-clean class already fixed three separate times elsewhere
 * in this diff (`listSurfaceNames`'s own `existsSync`/EACCES conflation,
 * twice), re-opened one layer up at this call site. Fixed: an
 * `inspectionError` now fails the repo too, with its own distinct message —
 * "cannot verify" is never reported as "verified clean," mirroring
 * `check-stale-skill-surface.mjs`'s own unconditional-exit-on-unreadable
 * contract.
 *
 * @param {{shadowed: object[], inspectionError: object|null}} inspection
 * @param {string} repoName
 * @returns {string|null} the failure message to print, or null if this repo passes
 */
function decideShadowFailure(inspection, repoName) {
  if (inspection.inspectionError) {
    return `stale-skill-surface FAILURE: cannot verify ${SHADOWING_SURFACES.join('/ or ')}/ for ${repoName}: ` +
      `${inspection.inspectionError.message} — this sync cannot confirm the target is not shadowed`;
  }
  if (inspection.shadowed.length === 0) return null;
  // Name the SURFACE per shadow, not just the skill: the remedy differs by
  // directory, and with two shadowing roots "shadowed by .github/skills" would
  // have been a wrong instruction half the time.
  return `stale-skill-surface FAILURE: ${inspection.shadowed.map(s => (s.surface ? `${s.surface}/${s.name}` : s.name)).join(', ')} ` +
    `shadowed by another discovered root — remove those copies before this sync can succeed for ${repoName}`;
}

/**
 * Turn a target IDENTITY (`{name, alias, path}`) into a fully-decorated sync
 * target by attaching the deployment fields the repo loop consumes.
 *
 * **This is the single construction site for a sync target, and that is the
 * point.** Two sources produce identities — the `CONSUMER_REPOS` registry and
 * `resolveAdHocTarget('--target-path')` — and both flow through here. The
 * alternative considered (and rejected) was to have each source build a complete
 * target and keep their field lists in agreement: that is a second list to
 * maintain against what the loop actually reads (`repo.files` feeds
 * `buildOwnedSourceTails` and `extractLiveSkillNames`), and a missing field
 * surfaces as an ad-hoc target silently copying nothing rather than as an error.
 * With one construction site an ad-hoc target cannot diverge from a registered
 * one — not because the lists match, but because there is only one list.
 *
 * `bundleForRepo()` takes no per-repo argument (every consumer gets every
 * bundle), so the "default deployment profile" an ad-hoc target needs already
 * exists and is the only profile there is.
 *
 * @param {{name: string, alias: string|null, path: string}} identity
 * @returns {{name: string, alias: string|null, path: string, files: string[], unresolved: object[]}}
 */
export function decorateTarget(identity) {
  const { files, unresolved } = bundleForRepo();
  return { ...identity, files, unresolved };
}

export const REPOS = CONSUMER_REPOS.map(decorateTarget);

// ── Helpers ────────────────────────────────────────────────────────────────

function sha256(filePath) {
  try {
    const content = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

function unifiedDiff(srcPath, dstPath, relFile) {
  try {
    // Use git diff --no-index for a proper unified diff
    // argv, no shell: a consumer path is data, never `%VAR%`/`$VAR` to expand
    return execFileSync('git', ['diff', '--no-index', '--unified=3', '--', dstPath, srcPath],
      { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (err) {
    // git diff --no-index exits 1 when files differ (that's normal)
    if (err.status === 1 && err.stdout) return err.stdout;
    return `  (diff unavailable: ${err.message})`;
  }
}

// ── Helpers (continued) ───────────────────────────────────────────────────

// `deepMerge` moved to ./lib/json-merge.mjs (2026-08-13, cross-agent-delivery-parity
// Phase 0). It was private here, so the merge contract the consumer sync depends on
// could not be asserted without reimplementing it. Imported at the top of this file —
// do NOT reintroduce a local copy; tests/mcp-parity.test.mjs asserts there isn't one.

// ── Main ───────────────────────────────────────────────────────────────────

/**
 * Classify a consumer's adoption tier by whether it can RUN the `.mjs` half.
 *
 * The bundle ships two independent halves: `.claude/skills/**` (markdown, read
 * directly by Claude Code, needs no runtime) and `scripts/.claude-skills/**`
 * (`.mjs`, whose imports resolve from the CONSUMER's own node_modules — the
 * exact set is derived by `requiredDeps()` in lib/install/deps.mjs, never
 * listed by hand here; an inline list is what drifted in upstream#57). A
 * consumer with no package.json is a
 * legitimate adopter of the first half only: the target language is irrelevant
 * to the skills' value (a Python diff audits as well as a TS one), but the
 * tooling half still needs a runtime.
 *
 * Deliberately advisory, never fatal — see the caller.
 *
 * @param {string} repoPath Consumer repo root.
 * @returns {{tier: 1|2, hasPackageJson: boolean, hasNodeModules: boolean}}
 */
function classifyConsumerRuntime(repoPath) {
  const hasPackageJson = fs.existsSync(path.join(repoPath, 'package.json'));
  const hasNodeModules = fs.existsSync(path.join(repoPath, 'node_modules'));
  return { tier: hasPackageJson ? 1 : 2, hasPackageJson, hasNodeModules };
}

/**
 * Does this consumer run the Azure profile with no embedding deployment pinned?
 *
 * The gap this closes (2026-07-20): `azure:doctor` has always been able to probe
 * a resource and lock in its real deployment name, but nothing ever POINTED at
 * it, so every new Azure consumer rediscovered the need the same way — an opaque
 * 400 on the first embedding call, or a `check-setup` warning they had to run
 * separately. Adoption time is when the operator can act on it.
 *
 * Deliberately advisory and OFFLINE. It does not run the probe:
 *   - the probe is a network call authenticated as the CONSUMER; sync
 *     distributes files and should not hold another repo's credentials.
 *   - `azure-doctor`'s `.env` containment guard is rooted at `process.cwd()`,
 *     so writing a consumer's file means spawning with that cwd — fine as an
 *     operator-chosen command, wrong as a silent side effect of `npm run sync`.
 *
 * @param {string} repoPath Consumer repo root.
 * @returns {{actionable: boolean}}
 */
function assessConsumerAzureEmbed(repoPath) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(repoPath, '.env'), 'utf-8');
  } catch {
    return { actionable: false };   // no .env → nothing configured to advise on
  }
  // fileValue ONLY — never liveValue. `resolveEnvValue` also reports this
  // (source) process's env, and the source machine exporting AZURE_OPENAI_*
  // would otherwise make every consumer look Azure-active.
  const read = (key) => {
    const raw = resolveEnvValue(key, { envFileText: text }).fileValue;
    return String(raw ?? '').trim().replace(/^["']|["']$/g, '').trim();
  };
  // Mirrors config.mjs's predicate exactly: absent, empty and whitespace-only
  // all collapse to "not set", so this advice and the runtime agree.
  return { actionable: read('AZURE_OPENAI_ENDPOINT') !== '' && read('AZURE_OPENAI_EMBED_DEPLOYMENT') === '' };
}

/**
 * Drop git's repo-scoped environment before this process runs ANY git command.
 *
 * ## The incident (root-caused 2026-07-30)
 *
 * git's hook machinery exports `GIT_DIR`/`GIT_WORK_TREE` into a hook's process
 * (documented, githooks(5)), and this CLI is invoked from `.githooks/pre-push`.
 * Those variables take PRECEDENCE OVER `cwd`. So every git call this process
 * makes with `cwd: <consumer>` silently retargeted the **pushing repo** instead:
 * `untrackNewlyIgnored` listed the SOURCE repo's tracked files, matched
 * `docs/arm-eval/sessions/*` from `UNTRACK_PATTERNS` against them, and ran
 * `git rm --cached` on the SOURCE index — un-tracking 25 committed, deliberately
 * auditable experiment records. The files stayed on disk, so it read as a staged
 * mass deletion nobody had asked for, and anyone committing with `git add -A`
 * afterwards would have deleted them for real.
 *
 * It fired **once per worktree** (a fresh worktree's index re-tracks the files;
 * the untrack is idempotent once they are gone) and never when the sync was run
 * by hand — which is exactly what made it look like a haunting rather than a bug.
 *
 * ## Why here, and not in the hook
 *
 * The hook could `unset` these, but that only protects invocations through THIS
 * hook. The property belongs to this program: a tool whose whole job is running
 * git against *other* repositories by `cwd` must never inherit a repo context
 * from whoever launched it. Doing it once at the process boundary also covers
 * every git call site in the sync — present and future — rather than the one we
 * happened to catch. Same reasoning, and the same `sanitizeGitEnv`, that
 * `prepush-check.mjs` already applies at the hook→sandbox boundary; this is the
 * sibling boundary that was missed.
 *
 * Safe for the sync's SOURCE-repo git calls too: with the variables gone, they
 * resolve from `cwd`, which is this repo — the same repo they intended.
 *
 * Sibling hazard, deliberately not touched: `lib/remove-legacy-synced.mjs` runs
 * `git rm -f --cached` with a bare `cwd` and no env option. It has no caller
 * (consumer-side asset, invoked by hand there), so it cannot fire today.
 */
function scrubAmbientGitEnv() {
  for (const name of getGitLocalEnvVarNames(process.cwd())) delete process.env[name];
}

async function main() {
  // This CLI WRITES INTO CONSUMER REPOS and its default is the real sync, so a
  // dropped `--dry-runn` is the exact opt-out shape that caused the three
  // incidents in check-cli-flags.mjs's header. It was unguarded until
  // 2026-07-20 and had additionally gone INVISIBLE to that gate: a comment here
  // naming `assertKnownFlags` made the name-based detector read the file as
  // already fixed, so it was reported as "baseline can shrink — fixed or gone".
  assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'sync-to-repos' });
  // assertKnownFlags validates NAMES only; a missing/empty/flag-shaped value, `--switch=value`, a positional,
  // a duplicate or both selectors would otherwise read as "absent" and sync EVERY consumer (or run for real).
  if (ARGV.errors.length) throw new ArgvError(`sync-to-repos: ${ARGV.errors.join('; ')}`);
  assertRepoRoot(import.meta.url);
  scrubAmbientGitEnv();

  let totalNew = 0;
  let totalUpdated = 0;
  let totalUnchanged = 0;
  let totalErrors = 0;
  const refused = createRefusalTally(); // divergence refusals by real count and kind (upstream report 137f312d), never as errors
  // Targets skipped because their directory is absent. Counted so the summary
  // can distinguish "synced, nothing to change" from "reached nothing at all" —
  // see the coverage line at the end of main().
  let totalSkipped = 0;
  // Targets whose base lag could NOT be established; rendered by `describeUnmeasuredTargets` (lib/sync-base-lag.mjs).
  const unmeasuredTargets = [];
  // 2221: one resolver for the whole run - its blob cache and total budget are shared across every consumer and path.
  const priorUpstream = createPriorUpstreamResolver({ sourceRoot: SOURCE_ROOT });
  const undeclaredDeps = [], circularHydrate = []; // per-consumer lines for the end-of-run summary: undeclared packages / a circular `skills:hydrate`

  // The ONE "which consumers does this run touch?" decision (lib/sync-argv.mjs selectTargets): an unusable
  // selector never falls through to "all".
  const selection = selectTargets(ARGV, REPOS);
  if (selection.error) {
    console.error(`${R}${selection.error}${X}`);
    console.error(`  Known: ${REPOS.map(r => r.name + ' (' + r.alias + ')').join(', ')}`);
    console.error(`  Or sync an unregistered repo by path: --target-path <dir>`);
    process.exit(1);
  }
  let targetRepos = selection.repos;
  if (selection.mode === 'path') {
    let identity;
    try {
      identity = resolveAdHocTarget(ARGV.targetPath, {
        warn: (m) => console.log(`  ${Y}warn${X}  ${m}`),
      });
    } catch (err) {
      console.error(`${R}${err.message}${X}`);
      process.exit(1);
    }
    targetRepos = [decorateTarget(identity)];
  }

  const dryRunSuffix = DRY_RUN ? ' ' + Y + '[DRY RUN]' + X : '';
  console.log(B + 'Audit-Loop Sync' + X + dryRunSuffix);
  console.log(`  Source: ${SOURCE_ROOT}`);
  console.log('');

  // Regenerate the sync manifest BEFORE copying — its hash content needs to
  // reflect what we're about to ship to consumers.  The manifest is itself
  // in CORE_ASSETS so it gets included in the file copy below.
  if (!DRY_RUN) {
    // Version-contract files = the core + arch import closure. These are the
    // files consumers must keep in lockstep. Other bundles (learning/debt)
    // are optional per-repo additions and not part of the version contract.
    const { files: manifestFiles } = versionContractBundle();
    const { manifest } = writeManifest(SOURCE_ROOT, manifestFiles, {
      repo: 'Lbstrydom/claude-engineering-skills',
    });
    console.log(`  ${G}manifest${X}  scripts/.sync-manifest.json @ ${manifest.commitSha?.slice(0, 7) || '?'} (${Object.keys(manifest.files).length} files)`);
    console.log('');
  }

  // The SOURCE repo's HEAD at sync time — stamped into every consumer manifest
  // below so a consumer can answer "which upstream commit is my bundle from?".
  // Read once (two `git` execs), not per-repo.
  //
  // Deliberately NOT taken off `writeManifest`'s return value above: on its
  // idempotency-skip path that returns the EXISTING on-disk manifest, whose
  // commitSha is stale by design — so a docs-only sync would stamp consumers
  // with a plausible but wrong sha. Plan: docs/plans/upstream-issue-reports.md §Phase 1.
  const sourceGitMeta = getGitMeta(SOURCE_ROOT);
  // Which source files differ from that sha RIGHT NOW. The bytes below are read
  // from the working tree, so a dirty file means the consumer receives code the
  // stamp cannot describe. Computed once (one `git status`), intersected
  // per-repo against that repo's own file set — a whole-repo flag would read
  // dirty on nearly every sync of this shared checkout and degrade every report
  // to `unknown`, which is noise, not honesty.
  const sourceDirtyPaths = listDirtyPaths(SOURCE_ROOT);

  // ── Pre-flight: the bundle about to ship must not carry an inert frontmatter
  // declaration. `skills:check` blocks this at PUSH, but the sync reads the
  // working tree, which may be ahead of (or behind) what was pushed — and a
  // consumer receives the built bundle with no way to notice that a declared
  // restriction (`disable-model-invocation: true` indented under
  // `description: |`, measured live 2026-09-03) silently stopped applying. Refuse
  // before touching any consumer; the same lib backs the consumer-side gate 9.
  {
    const liveTree = lintSkillTree(path.join(SOURCE_ROOT, ...LIVE_SURFACE.split('/')));
    if (!liveTree.ok) {
      console.error(`${R}✗ refusing to sync: ${LIVE_SURFACE}/ in the source tree has ` +
        `${liveTree.reason ? liveTree.reason : `${liveTree.findings.length} inert or unverifiable frontmatter declaration(s)`}${X}`);
      for (const f of liveTree.findings) console.error(`  ${R}✗${X} [${f.kind}] ${f.message}`);
      console.error(`${D}Fix it in skills/**, run npm run skills:regenerate, then re-run the sync.${X}`);
      process.exit(1);
    }
  }

  for (const rawRepo of targetRepos) {
    // Canonicalise + containment-check EVERY target, not just `--target-path`.
    // The registry is not automatically trustworthy — its local half
    // (consumer-repos.local.json) is an operator-authored file whose `path` is
    // used verbatim — and a safety guarantee that depends on which flag produced
    // a value rather than on the value itself will eventually be routed around.
    // Ad-hoc targets are already canonical, so this is a no-op for them.
    let repo;
    try {
      repo = canonicaliseRegistryTarget(rawRepo);
    } catch (err) {
      // A containment refusal is an ERROR, not a skip: it means a configured
      // target points somewhere it must never be written, and a run that
      // reported success would hide that.
      console.log(`${R}Refusing ${rawRepo.name}${X}: ${err.message}`);
      console.log('');
      totalErrors++;
      continue;
    }
    if (!repo) {
      console.log(`${Y}Skipping ${rawRepo.name}${X}: directory not found at ${rawRepo.path}`);
      console.log('');
      totalSkipped++;
      continue;
    }

    const mcpPlan = planRootMcp({ consumerRoot: repo.path, sourceRoot: SOURCE_ROOT, syncOptIn: loadOverrides(repo.path).syncOptIn, log: (n) => console.log(`  ${D}note${X}  ${n}`) }); repo = mcpPlan.scope(repo); // root .mcp.json is opt-in per consumer
    let repoNew = 0, repoUpdated = 0, repoUnchanged = 0, repoErrors = 0;
    // Counted, not silent: a non-zero value means two checkouts of this repo
    // disagree on line endings, which is worth knowing even though the sync now
    // absorbs it. Silence would hide the condition that used to block a target.
    let repoEolOnly = 0;
    let repoRemaps = 0, repoRewrites = 0, repoGcDeletions = 0;
    // Receipt inputs. Collected as we go so the committed trace describes what
    // this run ACTUALLY did, not what it set out to do.
    const receiptCreated = [];
    const receiptUpdated = [];
    const receiptOverridesHeld = [];
    const receiptDivergedOverwritten = [];
    const divergenceRefusals = [];
    const writtenHash = new Map();    // dst -> sha256 of the exact bytes written (or confirmed equal on disk): the manifest base
    const failedWrites = new Set();   // ERR'd destinations: their base is carried forward, never re-hashed
    const skippedWrites = new Set();  // source absent: likewise carried, but not a reason to keep the journal

    console.log(`${B}→ ${repo.name}${X} (${repo.path})`);
    // `measured: false` never stops the run; it is carried into the summary (see `describeUnmeasuredTargets`). Only a target this
    // run goes on to PROCESS can be miscounted as clean - a refusal already stops the run non-zero and names itself.
    const baseLag = await enforceBaseLagForTarget(repo, { dryRun: DRY_RUN, allowStale: ARGV.flags.allowStaleBase });
    if (!baseLag.proceed) { totalErrors++; console.log(''); continue; }
    if (!baseLag.measured) unmeasuredTargets.push({ name: repo.name, outcome: baseLag.outcome, applyVerdict: baseLag.applyVerdict });
    const syncPrOracle = syncPrOracleForTarget(repo.path, baseLag); // asks gh only for a stale-checkout ref (lib/sync-pr-state.mjs)
    // An unmerged sync PR strands this run's paths in the gitignored manifest (137f312d): stop BEFORE the lock or any write.
    { const op = guardOpenSyncPr(repo, { dryRun: DRY_RUN, allow: ARGV.flags.allowOpenSyncPr, colors: { R, Y, D, X } }); for (const l of op.lines) console.log(l);
      if (op.stop) { if (!DRY_RUN) totalErrors++; console.log(''); continue; } }

    // One sync at a time writes into a consumer (pre-push syncs from several worktrees race on payload, manifest and
    // receipt). Held until the receipt is committed (released below); a dry run writes nothing and takes no lock.
    let lock = null;
    let manifestWritten = false; // read after the lock is released (the summary), so declared outside the try
    if (!DRY_RUN) {
      try { lock = await acquireConsumerLock(repo.path); } catch (err) {
        console.log(`  ${R}SKIP${X}  ${repo.name}: ${err.code === 'LOCK_TIMEOUT' ? `another sync is writing into it (${err.message})` : `cannot take the sync lock: ${err.message}`}`);
        totalErrors++; console.log(''); continue;
      }
    }
    // Nor while a gate or train of THIS consumer holds the machine lease (lib/fleet/consumer-hold.mjs) - asked AFTER the sync lock, so a
    // wait for another sync cannot stale it; a dry run skips the same way but counts no error. Cooperative: a gate that starts later is not stopped.
    { let hold; try { hold = consumerLeaseHold(repo.path); } catch (e) { await lock?.release(); throw e; } if (hold.note) console.log(`  ${Y}note${X}  ${hold.note}`);
      if (hold.refuse) { console.log(`  ${DRY_RUN ? `${Y}WOULD SKIP` : `${R}SKIP`}${X}  ${repo.name}: ${hold.reason}`); await lock?.release(); if (!DRY_RUN) totalErrors++; console.log(''); continue; } }
    // A read that is not `absent`/`present` (or a path containment refused) is never read as "no file".
    const unusable = (r, what) => (['unreadable', 'malformed', 'refused'].includes(r.state)
      ? (console.log(`  ${R}ABORT${X}  ${what}: ${r.state} (${r.reason ?? r.message ?? r.code}) — not treated as absent`), true) : false);
    try { // the per-consumer lock is released in the matching `finally` (after the receipt commit)

    // Untracked source migrations are refused, never shipped (incident 2026-11-22; lib/sync-inventory.mjs).
    { const m = describeUntrackedMigrations(repo.name, { R, D, X }); for (const line of m.lines) console.log(line); if (m.failed) { repoErrors++; totalErrors++; } }
    // ── Pre-flight: stale .github/skills/ shadow detection ────────────────
    // Runs unconditionally (including --dry-run) since it uses the INTENDED
    // bundle contents, not post-write disk state — round-2 Gemini gate H1.
    // Wrapped in try/catch (round-2 shadow finding #3): an unexpected throw
    // from this check must never abort the whole sync run.
    //
    // A genuine SHADOW (not an orphan) fails this repo's sync (audit-code
    // round-1 H7): warn-and-continue let sync report success while Copilot
    // kept resolving the stale copy — the exact field incident (§1.3) this
    // plan exists to prevent, just relocated to the sync path instead of
    // install. Still never deletes anything; only refuses to let the run
    // claim success for a target whose intended live skills are unreachable.
    try {
      const inspection = inspectTargetSkillSurfaces({
        targetRoot: repo.path,
        desiredLiveNames: extractLiveSkillNames(repo.files),
      });
      const shadowFailure = decideShadowFailure(inspection, repo.name);
      if (shadowFailure) {
        console.error(`  ${R}✗ ${shadowFailure}${X}`);
        repoErrors++; totalErrors++;
      }
    } catch (err) {
      console.warn(`  ${Y}[stale-skill-surface] inspection failed unexpectedly: ${err.message}${X}`);
    }

    // ── Pre-flight: retired skill surfaces (advisory, D6b) ────────────────
    // A repo still carrying `~/.claude/skills/**` or `.agents/skills/**` from the
    // pre-retirement installer has those trees SHADOWING the copy this sync writes
    // (undefined precedence between roots) — say so, or a fixed repo still misbehaves.
    //
    // WARN only: never touch `$HOME`; the delete lives behind `install-skills.mjs
    // --uninstall-legacy`. Suppressed under `install.mjs`, which reports it too.
    if (!QUIET_LEGACY_CHECK) {
      try {
        const legacy = inspectLegacySurfaces({ repoRoot: repo.path });
        for (const line of describeLegacySurfaces(legacy)) {
          console.log(`  ${Y}legacy${X} ${line}`);
        }
        if (legacy.overall !== 'absent') {
          console.log(`  ${D}Remove it: node scripts/install-skills.mjs --uninstall-legacy --repo-root ${repo.path.replaceAll('\\', '/')}${X}`);
        }
      } catch (err) {
        // Advisory only — an inspection failure must never abort a sync.
        console.warn(`  ${Y}[legacy-surfaces] inspection failed: ${err.message}${X}`);
      }
    }

    // ── Pre-flight: adoption tier (advisory) ──────────────────────────────
    // WARN, never abort. A Tier-2 consumer still gets a fully-working
    // `.claude/skills/**` half; refusing the sync would withdraw value that
    // works in order to punish a missing package.json. The failure this
    // catches is SILENCE — pre-2026-07-20 a non-Node consumer got a green
    // sync and an inert tooling tree, discoverable only by running something.
    const runtime = classifyConsumerRuntime(repo.path);
    if (runtime.tier === 2) {
      console.log(`  ${Y}tier 2${X}   no package.json — skill markdown will work; the .mjs half will be INERT here`);
      // Concrete, paste-able example — NOT a `<placeholder>`. PowerShell
      // reserves `<`, so an angle-bracket command cannot be pasted at all
      // (repo-wide operator-doc rule; this bit us twice before 2026-07-02).
      //
      // The example is deliberately `openai-audit` and NOT `arch:render`:
      // Tier 2 means no package.json, which makes detectRepoStack return
      // python/unknown, which makes symbol-index/refresh.mjs short-circuit on
      // unsupported-stack — so an arch:render example would hand a Tier-2
      // operator the ONE command that cannot work for them. (Field report
      // 2026-07-20: that is exactly the loop a Python consumer ran.)
      const srcPosix = SOURCE_ROOT.replaceAll('\\', '/');
      console.log(`  ${D}Drive the tooling from THIS repo instead — run from the consumer's root:${X}`);
      // "$PLAN_FILE" rather than a literal plan path: a non-existent
      // docs/plans/*.md literal is a broken reference (check-docs-refs), and
      // the marked-placeholder form the checker wants uses angle brackets,
      // which PowerShell cannot paste. A shell var satisfies both — and is
      // what install-prepush-hook.mjs already emits.
      console.log(`  ${D}  AUDIT_ALLOW_FOREIGN_CWD=1 node ${srcPosix}/scripts/openai-audit.mjs code "$PLAN_FILE" --scope diff${X}`);
      console.log(`  ${D}  Which lenses fit this repo: node ${srcPosix}/scripts/skills-fit-check.mjs --repo-root .${X}`);
      console.log(`  ${D}  (see docs/runbooks/consumer-adoption.md § Runtime prerequisites)${X}`);
    } else if (!runtime.hasNodeModules) {
      console.log(`  ${Y}tier 1${X}   package.json present but no node_modules — run \`npm install\` in the consumer before using the .mjs half`);
    }

    // ── Pre-flight: Azure embedding deployment (advisory) ─────────────────
    // Silent unless actionable — an advisory that fires on every sync is one
    // nobody reads. The command is cd-scoped and paste-able (no <placeholders>:
    // PowerShell reserves `<`).
    if (assessConsumerAzureEmbed(repo.path).actionable) {
      const srcPosix = SOURCE_ROOT.replaceAll('\\', '/');
      const dstPosix = repo.path.replaceAll('\\', '/');
      console.log(`  ${Y}azure${X}    AZURE_OPENAI_ENDPOINT set but AZURE_OPENAI_EMBED_DEPLOYMENT is not — embeddings will use the default guess`);
      console.log(`  ${D}Probe this resource and lock in the real deployment name:${X}`);
      console.log(`  ${D}  cd ${dstPosix} && node ${srcPosix}/scripts/azure-doctor.mjs --fix${X}`);
    }

    // ── Pre-flight: ownership-aware preflight + gitignore validation ───────
    // Build ownership set from the source-side inventory. The verifier on the
    // consumer side derives an equivalent set from the manifest; for sync
    // itself we use the source paths directly.
    const ownedSourceTails = buildOwnedSourceTails(repo.files);
    const rewriteConfig = { ownedSourceTails };
    // 2221 for rewritten destinations: an earlier source blob rendered by the SAME outbound renderer with THIS consumer's config.
    // existingContent is null on purpose: a co-owned JSON surface must not fold today's disk into an "earlier version".
    const priorRenderer = (srcRel, dstRel) => (text) => {
      const r = renderOutbound({ srcRel, dstRel, srcContent: text, existingContent: null, rewriteConfig, blocks: blockRun.for(dstRel) });
      return { content: r.content, hits: r.rewrite.hits };
    };

    // Read the consumer's prior manifest BEFORE any write. Used for both
    // ownership preflight (collision detection) and GC (deletions).
    let priorManifestPath = path.join(repo.path, LAYOUT_CONSTANTS.MANIFEST_PATH); // re-pointed at the contained path on write
    let priorManifest = null;
    try {
      if (fs.existsSync(priorManifestPath)) {
        priorManifest = JSON.parse(fs.readFileSync(priorManifestPath, 'utf-8'));
      }
    } catch { /* corrupt prior manifest — treat as missing */ }
    const priorLayout = priorManifest?.layout || 'legacy';
    const priorFiles = mcpPlan.dropOmitted(priorManifest?.files || {});

    // ── Pre-flight #0: the consumer's own ownership declaration ────────────
    // Read before anything else consults it, and a malformed file ABORTS this
    // target. Fail-open here would silently resume overwriting the very paths
    // the consumer wrote this file to protect — the worst failure mode a guard
    // can have, because the operator's evidence that it is working is that the
    // sync ran clean. All errors are reported at once so a consumer fixes them
    // in one pass instead of one per sync.
    const overridesDoc = loadOverrides(repo.path);
    if (overridesDoc.errors.length) {
      console.log(`  ${R}ABORT${X}  ${OVERRIDES_PATH} is invalid; refusing to sync this target:`);
      for (const e of overridesDoc.errors) console.log(`    ${R}${e}${X}`);
      totalErrors++;
      console.log('');
      continue;
    }
    if (overridesDoc.present) {
      const n = overridesDoc.overrides.length;
      const g = overridesDoc.gitignoreExtra.length;
      console.log(`  ${D}overrides${X} ${OVERRIDES_PATH}: ${n} path rule(s), ${g} declared gitignore pattern(s)`);
    }

    // The previous receipt is the only durable record of what upstream's bytes
    // were at the last hold, so it is what makes "upstream has changed this
    // overridden path SINCE" answerable at all. Absent or malformed reads as
    // "no prior knowledge" — no `upstreamMoved` claim is made from it, because
    // an unknown is not a no.
    // An ABSENT receipt is "no prior knowledge". An unreadable, malformed or refused one is not: it is the rollback
    // guard's own history, and the late write would replace it. Resolve it (a merge conflict in this tracked file is the
    // usual cause: git checkout it or fix the conflict) — do not delete it.
    const rcptRead = readConsumerJson(repo.path, RECEIPT_PATH);
    if (unusable(rcptRead, RECEIPT_PATH)) { totalErrors++; console.log(''); continue; }
    const priorReceiptRaw = rcptRead.state === 'present' ? rcptRead.json : null;
    // Normalised here, so v1 (one object) and v2 (a list) answer the same
    // question the same way, and a FUTURE version is reported rather than read.
    const priorReceipt = readSyncReceipt(priorReceiptRaw);
    if (priorReceipt.status === 'unsupported') { console.log(`  ${R}ABORT${X}  ${RECEIPT_PATH}: version ${priorReceipt.version} is newer than this bundle's v${RECEIPT_VERSION}; history unreadable — sync from a current bundle`); totalErrors++; console.log(''); continue; }
    if (priorReceipt.status === 'unreadable') { console.log(`  ${R}ABORT${X}  ${RECEIPT_PATH}: valid JSON but not a receipt — refusing to replace it`); totalErrors++; console.log(''); continue; }
    const priorReceiptHeld = new Map();
    for (const h of latestReceiptEntry(priorReceipt)?.overridesHeld || []) {
      if (h && typeof h.path === 'string') priorReceiptHeld.set(h.path, h);
    }
    // Block holds (docs/plans/sync-skill-block-holds.md): fragments load here, and an unusable one ABORTS like a bad overrides file.
    const blockRun = createBlockRun({ repoRoot: repo.path, overridesDoc, receiptEntries: priorReceipt.entries, read: readConsumerFile });
    if (blockRun.errors.length) { console.log(`  ${R}ABORT${X}  ${OVERRIDES_PATH} blocks are unusable; refusing to sync this target:`); for (const e of blockRun.errors) console.log(`    ${R}${e}${X}`); totalErrors++; console.log(''); continue; }

    // Would this sync move the consumer BACKWARDS? A pre-push hook fires before
    // the remote accepts, so a rejected push from a stale tree used to rewrite
    // every consumer and log it as a success — see lib/sync-rollback-guard.mjs.
    const rollback = rollbackAgainstStamps(
      [latestReceiptEntry(priorReceipt), manifestStamp(priorManifest)], sourceGitMeta?.commitSha ?? null, createGitAncestry(SOURCE_ROOT),
    );
    const rollbackPlan = planRollbackResponse(rollback, {
      repoName: repo.name, allowRollback: ALLOW_ROLLBACK, colors: { R, Y, D, X },
    });
    for (const line of rollbackPlan.lines) console.log(line);
    if (rollbackPlan.abort) { totalErrors++; console.log(''); continue; }

    // ── Ownership-rollback detection ──────────────────────────────────────
    // The manifest is TRACKED while the files it owns are gitignored, so a
    // merge/reset/checkout rolls the ownership record backwards while the files
    // survive. Every file synced since then reads as an unowned collision and
    // aborts the whole target — the consumer silently stops receiving updates,
    // and nothing reports it at the moment the damage is done. That went
    // undetected for five weeks and recurred on a second consumer.
    //
    // The watermark is gitignored, so it does NOT move when the manifest does.
    // A prior manifest older or smaller than the watermark is therefore proof
    // the record regressed, available on the very next sync.
    //
    // Advisory only: it explains a state the collision guard already handles,
    // and a stale watermark must never block a legitimate sync.
    const wm = readConsumerJson(repo.path, LAYOUT_CONSTANTS.OWNERSHIP_WATERMARK);
    const watermark = wm.state === 'present' ? wm.json : null; // advisory: absent/corrupt reads as no watermark, never blocks
    const regression = detectOwnershipRegression(watermark, priorManifest);
    if (regression) {
      console.log(`  ${R}ownership record regressed${X} — the manifest moved backwards since our last sync.`);
      if (regression.shrankBy > 0) {
        console.log(`    ${D}files: ${regression.recordedCount} recorded → ${regression.priorCount} now (${regression.shrankBy} lost)${X}`);
      }
      if (regression.wentBackwards) {
        console.log(`    ${D}generatedAt: ${regression.recordedAt} → ${regression.priorAt}${X}`);
      }
      console.log(`    ${D}This happens when scripts/.sync-manifest.json is still TRACKED and a merge,`);
      console.log(`    reset or branch checkout reverted it while its gitignored files stayed on disk.`);
      console.log(`    Content-derived ownership already handles it (auto-adopt below); to remove the`);
      console.log(`    footgun entirely, untrack the manifest — see docs/plans/sync-ownership-from-content.md §B.${X}`);
    }

    // Pre-flight #1: gitignore managed-block well-formedness. Abort BEFORE
    // any write if the block is in a malformed state — fail-fast prevents
    // a half-installed tree paired with stale ignores.
    // Only ABSENT means no file: an existing .gitignore that cannot be read must never be rebuilt from nothing, which
    // would replace the consumer's whole file with just the managed block.
    const giRead = readConsumerFile(repo.path, LAYOUT_CONSTANTS.GITIGNORE_PATH);
    if (unusable(giRead, '.gitignore preflight')) { totalErrors++; console.log(''); continue; }
    const priorGitignore = giRead.state === 'present' ? giRead.content : null;
    const giLines = [
        // The tooling dir is layout-derived, so it stays here; everything else
        // is in MANAGED_IGNORE_PATTERNS. The block's contents used to be split
        // between that constant and an inline list right here — so "what does
        // the managed block ignore?" had no single answer, and a guard test
        // comparing the untrack allow-list against it read half the truth.
        LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR + '/',
        ...MANAGED_IGNORE_PATTERNS,
        // Consumer-declared patterns, appended INSIDE our own fence. The block
        // is rewritten wholesale every sync, so a line a consumer adds inside it
        // is deleted on the next run — which is how `.audit-loop/cache/` was
        // lost from a consumer on 2026-08-29, from inside a fence whose own
        // marker says DO NOT EDIT INSIDE. That fence protects the region from
        // humans and not from us. Making the block `upstream ∪ declared` gives
        // the consumer a place to put the line that the sync will honour.
        ...renderGitignoreExtras(overridesDoc.gitignoreExtra),
      ];
    const giPreview = updateManagedBlock(priorGitignore, giLines);
    if (giPreview.action === 'abort') {
      console.log(`  ${R}ABORT${X}  .gitignore preflight: ${giPreview.error}`);
      totalErrors++;
      console.log('');
      continue;
    }

    // Pre-flight #1b: managed .gitattributes block. We write synced surfaces
    // with LF; on Windows consumers (core.autocrlf) git checks them out as CRLF
    // and reports every synced .md/.json as perpetually "modified" (EOL-only
    // churn). Pin the TRACKED synced surfaces to `eol=lf` so git stores +
    // checks them out as LF — no churn. Reuses the same content-agnostic
    // managed-block machinery as .gitignore (same marker sentinels; one block
    // per file). Precise globs only — never the consumer's own files.
    //
    // DERIVED from this bundle's own destinations (lib/sync-eol-pins.mjs), not
    // hand-listed: the inline list drifted and silently omitted
    // `.audit-loop/expected-schema.json` — a tracked synced surface sitting
    // beside the migrations glob. `computeEolPins` iterates the DESTINATIONS,
    // so a new tracked surface with no covering glob aborts here instead of
    // shipping perpetual churn. (scripts/.claude-skills/** is gitignored and
    // therefore exempt; see `isPinExempt`.)
    const gaRead = readConsumerFile(repo.path, LAYOUT_CONSTANTS.GITATTRIBUTES_PATH);
    if (unusable(gaRead, '.gitattributes preflight')) { totalErrors++; console.log(''); continue; }
    const priorGitattributes = gaRead.state === 'present' ? gaRead.content : null;
    const eolPins = computeEolPins(repo.files.map(sourceRelToDestRel));
    if (eolPins.uncovered.length) {
      console.log(`  ${R}ABORT${X}  .gitattributes preflight: ${eolPins.uncovered.length} trackable synced destination(s) have no EOL pin.`);
      console.log(`           Add a covering glob to EOL_PIN_GLOBS in scripts/lib/sync-eol-pins.mjs:`);
      for (const p of eolPins.uncovered.slice(0, 10)) console.log(`             ${p}`);
      if (eolPins.uncovered.length > 10) console.log(`             … and ${eolPins.uncovered.length - 10} more`);
      totalErrors++;
      console.log('');
      continue;
    }
    const gaLines = renderEolPinLines(eolPins.pins);
    const gaPreview = updateManagedBlock(priorGitattributes, gaLines);
    if (gaPreview.action === 'abort') {
      console.log(`  ${R}ABORT${X}  .gitattributes preflight: ${gaPreview.error}`);
      totalErrors++;
      console.log('');
      continue;
    }

    // Pre-flight #2: ownership scan. For each destination we intend to write
    // OR delete, ensure no foreign file is at that destination. Foreign =
    // exists on disk AND not present in the prior manifest under any layout
    // (legacy or isolated).
    const intendedWrites = new Map(); // dstRel → srcRel
    for (const srcRel of repo.files) {
      const dstRel = sourceRelToDestRel(srcRel);
      intendedWrites.set(dstRel, srcRel);
    }
    const badSources = blockRun.checkSources([...intendedWrites.keys(), ...Object.keys(priorFiles)]);
    if (badSources.length) { console.log(`  ${R}ABORT${X}  ${OVERRIDES_PATH}:`); for (const e of badSources) console.log(`    ${R}${e}${X}`); totalErrors++; console.log(''); continue; }
    const journalRead = readConsumerJson(repo.path, LAYOUT_CONSTANTS.IN_PROGRESS_JOURNAL);
    if (journalRead.state === 'refused') { unusable(journalRead, LAYOUT_CONSTANTS.IN_PROGRESS_JOURNAL); totalErrors++; console.log(''); continue; }
    // recovery state only: an unreadable/malformed journal reads as empty (unproven files then collide, which is the safe side)
    const journalDestinations = new Set(journalRead.state === 'present' && Array.isArray(journalRead.json.destinations) ? journalRead.json.destinations : []);
    const collisions = [];
    const sharedMerge = []; // shared config surfaces: MERGED (consumer keys preserved), never claimed as ours
    const contentOwned = []; // orphans proved ours by evidence: our banner, byte-identity, or an EARLIER upstream version
    for (const [dstRel, srcRel] of intendedWrites) {
      if (!fs.existsSync(path.join(repo.path, dstRel))) continue;
      // Manifest (either layout) or an interrupted run's journal already vouches for it.
      if (Object.prototype.hasOwnProperty.call(priorFiles, dstRel) || journalDestinations.has(dstRel)
        || (priorLayout === 'legacy' && Object.prototype.hasOwnProperty.call(priorFiles, srcRel))) continue;
      // Same path in and out (`dst === src`) is NOT evidence: a consumer's own `.claude/skills/<name>/SKILL.md` has it too.
      // Ownership is proved by the bytes (lib/sync-outbound.mjs `decideUnmanifested`, built on the SAME renderer the write
      // loop uses, so a byte-identical orphan is recognised whatever its type); a shared config surface is merged instead.
      const dest = readConsumerFile(repo.path, dstRel);
      const verdict = decideUnmanifested({
        srcRel, dstRel, destContent: dest.state === 'present' ? dest.content : null, sourceText: mcpPlan.textFor(srcRel) ?? readSourceOrNull(srcRel),
        rewriteConfig, blocks: blockRun.for(dstRel), bannerMarker: BANNER_MARKER,
        priorUpstreamMatches: ({ acceptRaw } = {}) => { const h = hashConsumerFile(repo.path, dstRel); (priorUpstream.stats.outcomes[srcRel] ??= { asked: 0, nullWhy: null }).hashState = h.state; return h.state === 'present' ? priorUpstream.matches(srcRel, h.hash.slice('sha256:'.length), { render: priorRenderer(srcRel, dstRel), acceptRaw: acceptRaw !== false }) : null; },
      });
      if (verdict.disposition === 'owned') contentOwned.push({ dstRel, evidence: verdict.evidence });
      else if (verdict.disposition === 'shared-merge') sharedMerge.push(dstRel);
      else collisions.push(dstRel);
    }
    if (sharedMerge.length && !DRY_RUN) {
      console.log(`  ${D}merge${X}  ${sharedMerge.length} shared config surface(s) not in the prior manifest — consumer keys preserved: ${sharedMerge.join(', ')}`);
    }
    if (contentOwned.length) {
      // Reported every run, never silent. This path exists because the manifest
      // regressed, and a silent auto-adopt would hide a recurring rollback
      // behind a clean-looking sync — trading a loud abort for a quiet
      // pathology. The regression warning above usually accompanies it.
      console.log(`  ${Y}adopt${X}  ${contentOwned.length} orphan(s) proved ours by content — ownership record had lost them:`);
      for (const { dstRel, evidence } of contentOwned.slice(0, 10)) {
        console.log(`    ${D}owned${X}  ${dstRel} ${D}(${describeEvidence(evidence)})${X}`);
      }
      if (contentOwned.length > 10) console.log(`    ${D}... ${contentOwned.length - 10} more${X}`);
    }
    if (collisions.length && ADOPT_ORPHANS) {
      // Operator override. Each orphan is reported with whether its on-disk
      // content still matches what we are about to write, because that is the
      // difference between "re-record a file we already produced" and
      // "discard whatever is there". Never inferred — the operator is told.
      console.log(`  ${Y}adopt${X}  ${collisions.length} orphan(s) — recording as owned (--adopt-orphans):`);
      for (const dstRel of collisions) {
        // Report EVIDENCE of provenance, not a content diff. Comparing against
        // raw source is useless here: outbound content is banner-injected, so
        // every relocated file would read "differs" and the operator would
        // learn to ignore the line. Our banner is the discriminating signal —
        // a consumer-authored file cannot carry it.
        let status;
        try {
          const onDisk = fs.readFileSync(path.join(repo.path, dstRel), 'utf-8');
          status = onDisk.includes(BANNER_MARKER)
            ? 'carries our upstream-owned banner — provably ours'
            : `${R}NO banner — inspect before adopting${X}${D}`;
        } catch { status = 'unreadable'; }
        console.log(`    ${Y}orphan${X}  ${dstRel} ${D}(${status})${X}`);
      }
      collisions.length = 0;   // adopted: fall through to the normal write path
    }
    if (collisions.length) {
      // Reported under --dry-run TOO. It used to be `collisions.length &&
      // !DRY_RUN`, so a dry run of a consumer that a real sync would refuse
      // outright printed a clean file-count summary — the one command an
      // operator reaches for to ask "what would this do?" could not see the
      // whole-target abort. That cost a real investigation an hour.
      console.log(`  ${R}${DRY_RUN ? 'would ABORT' : 'ABORT'}${X}  ${collisions.length} unowned collision(s); will not overwrite.`);
      for (const c of collisions.slice(0, 10)) console.log(`    ${R}collide${X}  ${c} ${D}${JSON.stringify(priorUpstream.stats.outcomes[intendedWrites.get(c)] ?? { asked: 0 })}${X}`);
      if (collisions.length > 10) console.log(`    ${D}... ${collisions.length - 10} more${X}`);
      // These survived the content check: no banner, and not byte-identical to
      // what we would write. That is the residue the guard exists for — most
      // plausibly a real consumer file, or one of ours that was edited in place
      // (itself a governance violation worth seeing). --adopt-orphans still
      // overrides, after checking the reported paths.
      console.log(`    ${D}no banner and differs from source — inspect before adopting (prior-upstream history: ${JSON.stringify({ ...priorUpstream.stats, outcomes: undefined })}; per path above: asked 0 = the oracle was never consulted)${X}`);
      console.log(`    ${D}if these are ours, re-run with --adopt-orphans to re-record them${X}`);
      totalErrors++;
      console.log('');
      continue;
    }

    // ── Apply the managed blocks FIRST (so tooling is ignored before any payload lands, and a block that went unusable since
    // preflight stops the target before any PAYLOAD or journal is written; a block already rewritten is idempotent and carries no ownership). Recomputed from a FRESH read, so an edit since preflight is
    // kept; the read-to-rename window that remains is the atomic write's, not closable without an OS lock.
    if (!DRY_RUN) {
      let blockFailed = false;
      for (const [rel, lines] of [[LAYOUT_CONSTANTS.GITATTRIBUTES_PATH, gaLines], [LAYOUT_CONSTANTS.GITIGNORE_PATH, giLines]]) {
        const m = applyManagedBlock({ lines, read: () => readConsumerFile(repo.path, rel), write: (text) => writeConsumerFile(repo.path, rel, text) });
        if (!m.ok) { console.log(`  ${R}ABORT${X}  ${rel} write failed: ${m.error}; no payload written`); blockFailed = true; break; }
      }
      if (blockFailed) { totalErrors++; console.log(''); continue; }
    }

    // Pre-flight passed; write the in-progress journal so a crash here on
    // first-migration can be recognised next run.
    // The journal is a PRECONDITION of the payload writes: a first sync killed mid-way has no manifest, and the journal is then
    // its only ownership record. A target that cannot journal writes no payload (the managed blocks above are idempotent).
    if (!DRY_RUN) {
      const j = beginJournal({ destinations: [...intendedWrites.keys()], write: (text) => writeConsumerFile(repo.path, LAYOUT_CONSTANTS.IN_PROGRESS_JOURNAL, text) });
      if (!j.ok) { console.log(`  ${R}ABORT${X}  journal write failed: ${j.error}; no payload written`); totalErrors++; console.log(''); continue; }
    }

    // ── Per-file writes ────────────────────────────────────────────────────
    for (const srcRel of repo.files) {
      const dstRel = sourceRelToDestRel(srcRel);
      const srcPath = path.join(SOURCE_ROOT, srcRel);
      const dstPath = path.join(repo.path, dstRel);

      if (!fs.existsSync(srcPath)) {
        console.log(`  ${Y}skip${X}  ${srcRel} ${D}(not in source)${X}`);
        skippedWrites.add(dstRel);   // not written: carry its base, never hash the disk bytes
        continue;
      }

      if (dstRel !== srcRel) repoRemaps++;

      // Read source content; apply ownership-aware command rewriter where
      // applicable. JSON files: merge with existing consumer content first,
      // then rewrite the merged tree. Text files: rewrite directly.
      let srcContent;
      try { srcContent = mcpPlan.textFor(srcRel) ?? fs.readFileSync(srcPath, 'utf-8'); }
      catch (err) {
        console.log(`  ${R}ERR${X}  ${srcRel}: read failed: ${err.message?.slice(0, 100)}`);
        repoErrors++; totalErrors++; failedWrites.add(dstRel);
        continue;
      }

      const dstExists = fs.existsSync(dstPath);
      const coOwnedJson = isCoOwnedJsonDest(srcRel);
      // ONE renderer (lib/sync-outbound.mjs): EOL fold, JSON stage (merge only for a shared surface; an upstream-exclusive JSON is
      // REPLACED), pin guard, rewriter, banner — the same bytes the ownership scan compares against.
      let rendered;
      try {
        const existing = coOwnedJson && dstExists ? readConsumerFile(repo.path, dstRel) : null; // contained: a link in the path is refused
        if (existing && existing.state !== 'present') throw new Error(`existing file is ${existing.state} (${existing.reason ?? existing.message ?? existing.code})`);
        rendered = renderOutbound({ srcRel, dstRel, srcContent, existingContent: existing ? existing.content : null, rewriteConfig, blocks: blockRun.for(dstRel) });
        blockRun.reached(dstRel);
      } catch (err) {
        console.log(`  ${R}ERR${X}  ${dstRel}: ${dstRel.endsWith('.json') ? 'JSON merge' : 'render'} failed: ${err.name === 'SlotError' ? err.message : err.message?.slice(0, 100)}`);
        if (err.name === 'SlotError') for (const l of blockRun.renderFailed(dstRel, err)) console.log(`${D}${l}${X}`);
        repoErrors++; totalErrors++; failedWrites.add(dstRel);
        continue;
      }
      if (rendered.pinsHeld.length) console.log(`  ${Y}pinned${X} ${dstRel} ${D}— kept this repo's pinned launcher for ${rendered.pinsHeld.map((h) => `${h.key}.${h.server}`).join(', ')} (upstream's is an unpinned fetch)${X}`);
      const outContent = rendered.content;
      const rewriteResult = rendered.rewrite;
      if (rewriteResult.changed) repoRewrites++;

      // Compute hashes against final outbound content (so the manifest's
      // hashes match what we actually write).
      const srcHash = crypto.createHash('sha256').update(outContent).digest('hex');
      const dstHash = dstExists
        ? crypto.createHash('sha256').update(fs.readFileSync(dstPath)).digest('hex')
        : null;

      if (srcHash === dstHash) {
        for (const w of blockRun.landed(dstRel, rendered.blocksApplied)) console.log(`  ${Y}note${X}  ${w}`);
        writtenHash.set(dstRel, `sha256:${srcHash}`); // the disk bytes ARE the outbound bytes
        repoUnchanged++; totalUnchanged++;
        continue;
      }

      // Same content, different line endings => rewrite the line endings, and nothing else: by definition not consumer
      // content, so safe before the divergence gate. Why here, why REPAIRED rather than skipped, and the 2026-08-30
      // measurement: `eolInsensitiveEqual` (lib/sync-divergence.mjs) §"Where the sync asks it".
      // The override decision comes FIRST: a path the consumer declared held is not rewritten for any reason, line endings
      // included (it falls through to the gate, which HOLDs and records it).
      const bookkeeping = isSyncBookkeeping(dstRel);
      const override = bookkeeping ? null : matchOverride(dstRel, overridesDoc.overrides);
      const eolOnlyDiff = dstExists && !override
        && eolInsensitiveEqual(outContent, fs.readFileSync(dstPath));
      if (eolOnlyDiff && DRY_RUN) {
        repoUnchanged++; totalUnchanged++;
        repoEolOnly++;
        continue;
      }
      if (eolOnlyDiff) {
        try {
          writeConsumerFile(repo.path, dstRel, outContent);
          writtenHash.set(dstRel, `sha256:${srcHash}`);
          repoEolOnly++;
          console.log(`  ${D}eol${X}   ${dstRel} ${D}(rewrote CRLF → LF; content unchanged)${X}`);
        } catch (err) {
          console.log(`  ${R}ERR${X}  ${dstRel}: ${err.message}`);
          repoErrors++; totalErrors++; failedWrites.add(dstRel);
        }
        continue;
      }

      // ── Consumer-divergence gate ────────────────────────────────────────
      //
      // Everything above this point asked only "is this destination OURS?".
      // A yes has always licensed an unconditional overwrite, so a consumer's
      // deliberate, merged divergence was reverted silently and the only record
      // was a gitignored manifest (upstream report 5b1a121e). This asks the
      // second question — "has the consumer changed it since we last wrote it?"
      // — against the base the manifest already carries, so it cannot fire on
      // an ordinary upstream update (see lib/sync-divergence.mjs).
      // The sync's own bookkeeping is exempt: it carries a timestamp/HEAD sha
      // and so differs on EVERY run, which would print "overwrote consumer
      // content" on every sync of every consumer and train the operator to
      // ignore the one line that matters.
      const baseHash = priorFiles[dstRel] ?? (priorLayout === 'legacy' ? priorFiles[srcRel] : undefined);
      const baseState = bookkeeping ? BASE_STATE.PRISTINE : classifyAgainstBase({
        baseHash,
        diskHash: dstHash,
      });
      // git is consulted ONLY for a diverged path — a handful per run in steady
      // state, so the 751-file bundle never pays for it.
      const vcs = (!override && baseState === BASE_STATE.DIVERGED)
        ? readDivergenceVcs(repo.path, dstRel, baseHash, { syncPrOracle })
        : null;
      // 2221: a diverged file that equals an EARLIER upstream version is stale, not edited. A rewritten destination never holds raw source
      // bytes, so each earlier blob is RENDERED through the same outbound pipeline (priorRenderer) and compared as rendered-to-rendered;
      // RAW blob hashes count only when this destination has no rewrites, so a raw blob committed at a rewritten path stays a divergence.
      if (vcs) vcs.priorUpstream = priorUpstream.matches(srcRel, dstHash, { render: priorRenderer(srcRel, dstRel), acceptRaw: !rewriteResult.hits });
      const blockAdoption = blockRun.adoption({ dstRel, baseState, override, vcs });
      const decision = decideAction({
        baseState,
        vcs,
        overrideActive: Boolean(override),
        allowOverwriteDiverged: OVERWRITE_DIVERGED,
        blockAdoption,
      });

      if (decision.action === ACTION.HOLD) {
        // An override freezes a path; it must never also freeze the consumer's
        // knowledge that upstream moved on. Asked of the MANIFEST BASE, which a
        // hold never moves, so the verdict is STANDING rather than the one-shot
        // the previous receipt gave; `upstreamMoved: null` is undetermined,
        // never "not moved", and one destination class must still ask that
        // receipt. Why, and the measured four-run table: `classifyHeldStaleness`.
        const staleness = classifyHeldStaleness({
          baseHash, priorHeldSha: priorReceiptHeld.get(dstRel)?.upstreamSha,
          outboundHash: srcHash, outboundDependsOnDisk: coOwnedJson && dstExists,
        });
        receiptOverridesHeld.push({ path: dstRel, reason: override.reason, upstreamSha: srcHash,
          upstreamMoved: staleness.moved, upstreamMovedBasis: staleness.basis });
        console.log(`  ${D}hold${X}  ${dstRel} ${D}(${describeReason(decision.reason)}: ${override.reason})${X}`);
        if (staleness.moved) console.log(`    ${Y}upstream content for this path has CHANGED since we last wrote it${X} ${D}(${staleness.movedFrom.slice(0, 7)} → ${srcHash.slice(0, 7)}); review whether the override still applies${X}`);
        continue;
      }

      if (decision.action === ACTION.REFUSE) {
        divergenceRefusals.push({ path: dstRel, reason: decision.reason, staleSyncRef: vcs?.staleSyncRef ?? null, staleSyncPr: vcs?.staleSyncPr ?? null });
        const hint = blockRun.refusalHint(dstRel, decision.reason, blockAdoption);
        if (hint) console.log(`  ${Y}refused${X} ${dstRel} ${D}— ${hint}${X}`);
        continue;
      }
      const moved = recheckClosedPrAdoption(decision, { dstRel, dstPath, dstHash, vcs }); // rule 2c re-reads before writing
      if (moved) { divergenceRefusals.push(moved); console.log(`  ${Y}refused${X} ${dstRel} ${D}— changed on disk while the sync checked its sync PR; re-run${X}`); continue; }

      const isNew = dstHash === null;
      const remappedLabel = dstRel !== srcRel ? ` ${D}(was ${srcRel})${X}` : '';
      const rewriteLabel = rewriteResult.hits ? ` ${D}[${rewriteResult.hits} rewrites]${X}` : '';
      const label = isNew ? `${G}new${X}  ` : `${Y}upd${X}  `;
      console.log(`  ${label} ${dstRel}${remappedLabel}${rewriteLabel}${D}${blockRun.label(dstRel)}${X}`);
      if (decision.action === ACTION.WRITE_LOUD) {
        // Non-negotiable #1 of the fix: the sync must be LOUD about every
        // overwrite of content it did not itself write, even the ones it is
        // allowed to perform. Printed per-file rather than only in the summary,
        // because the summary is what an operator skims and the path is what
        // they need.
        console.log(`    ${Y}overwrote consumer content${X} ${D}— ${describeReason(decision.reason)}${X}`);
      }

      if (DRY_RUN) {
        if (!isNew) {
          const lines = unifiedDiff(srcPath, dstPath, dstRel).split('\n');
          const preview = lines.slice(0, 40).join('\n');
          const truncated = lines.length > 40;
          console.log(preview.split('\n').map((l) => '    ' + l).join('\n'));
          if (truncated) console.log(`    ${D}... ${lines.length - 40} more lines${X}`);
        }
      } else {
        try {
          // S2 layer 2 — containment lives in writeConsumerFile (lib/sync-consumer-io.mjs), the one write seam for
          // EVERY consumer write, payload and bookkeeping alike. Canonicalising the target ROOT is
          // necessary but not sufficient: a managed destination beneath it
          // (`.claude/`, `scripts/.claude-skills/`, …) can itself be a symlink
          // or Windows junction pointing outside, and we would follow it and
          // overwrite files the operator never named. Re-derived from
          // (repo.path, dstRel) rather than trusting the precomputed dstPath,
          // so the value written is the value validated.
          writeConsumerFile(repo.path, dstRel, outContent); // contains, creates parents, writes atomically
        } catch (err) {
          console.log(`  ${R}ERR${X}  ${dstRel}: ${err.message}`);
          repoErrors++; totalErrors++; failedWrites.add(dstRel);
          continue;
        }
      }

      writtenHash.set(dstRel, `sha256:${srcHash}`); // the exact bytes just handed to the write (all rendering stages applied)
      for (const w of blockRun.landed(dstRel, rendered.blocksApplied)) console.log(`    ${Y}${w}${X}`);
      if (decision.reason === 'block-hold-migration') console.log(`    ${D}adoptHeldFile on ${dstRel} is now spent; remove it from ${OVERRIDES_PATH}${X}`);
      if (isNew) { repoNew++; totalNew++; if (!bookkeeping) receiptCreated.push(dstRel); }
      else { repoUpdated++; totalUpdated++; if (!bookkeeping) receiptUpdated.push(dstRel); }
      if (decision.action === ACTION.WRITE_LOUD) {
        receiptDivergedOverwritten.push(overwriteReceiptEntry(dstRel, decision, vcs));
      }
    }

    // ── GC: delete what upstream no longer ships — plan, delete through the
    // containment oracle, record ONLY what happened (lib/sync-gc.mjs). Orphans
    // outside the tooling dir are TRACKED consumer files: advise, never delete,
    // and count what still cites them before suggesting removal.
    const intendedDests = new Set(intendedWrites.keys());
    const gcPlan = planGarbageCollection({
      priorFiles, intendedDests, toolingDir: LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR,
      exists: (rel) => fs.existsSync(path.join(repo.path, rel)),
      probe: (rel) => hashConsumerFile(repo.path, rel), // a retired file the consumer EDITED is held, as the write path never overwrites one
      // Retired migrations and synced skills (e.g. ship -> ship-checked): unedited -> deleted, edited/declared -> held (lib/sync-gc.mjs).
      retirePrefixes: [LAYOUT_CONSTANTS.MIGRATIONS_DEST_PREFIX, LAYOUT_CONSTANTS.SKILLS_DEST_PREFIX],
      isDeclaredDivergence: (rel) => matchOverride(rel, overridesDoc.overrides) != null || blockRun.isDeclared(rel),
    });
    const { orphanedTracked } = gcPlan;
    if (orphanedTracked.length) {
      console.log(`  ${Y}↳ ${orphanedTracked.length} file(s) we no longer sync are still present${X} ${D}(likely renamed upstream; sync will NOT delete a tracked file):${X}`);
      for (const f of orphanedTracked.slice(0, 8)) {
        const { count, reason } = countCitations(repo.path, f);
        const hint = count === null ? `${Y}— citation count unavailable (${reason})${X}`
          : count > 0 ? `${Y}— ${count} file(s) still cite it; repoint before removing${X}` : `${D}— no inbound citations${X}`;
        console.log(`    ${D}${f}${X} ${hint}`);
      }
    }
    // A probe that could not answer (refused / unreadable) skips GC for the WHOLE target: nothing is deleted on a guess.
    const gcSkipped = gcPlan.probeFailed.length > 0;
    const gcRun = gcSkipped ? [] : [...gcPlan.deletions, ...gcPlan.alreadyAbsent, ...(OVERWRITE_DIVERGED ? gcPlan.divergedHeld : [])]; // absent ones: prune their folders
    let gcResult = { deleted: [], absent: [], held: [], failed: [] };
    if (gcRun.length && DRY_RUN) {
      console.log(`  ${D}gc dry-run: ${gcRun.length - gcPlan.alreadyAbsent.length} file(s) would be deleted${X}`);
    } else if (gcRun.length) {
      gcResult = executeGarbageCollection({ root: repo.path, deletions: gcRun, expectHash: Object.fromEntries(gcRun.map((rel) => [rel, gcPlan.probedHash[rel]])), pruneEmptyDirsUnder: [LAYOUT_CONSTANTS.SKILLS_DEST_PREFIX] });
      repoGcDeletions = gcResult.deleted.length;
      if (repoGcDeletions) console.log(`  ${D}gc: removed ${repoGcDeletions} stale file(s)${X}`);
      for (const rel of gcResult.deleted) if (gcPlan.divergedHeld.includes(rel)) receiptDivergedOverwritten.push({ path: rel, reason: 'diverged-retired-upstream' });
    }
    // Retired but NOT deleted: edited locally (deleted only under --overwrite-diverged), a malformed ownership record (never
    // deleted), or changed between the probe and the unlink. Their prior manifest entries are carried forward, below.
    const retiredHeld = gcSkipped ? [] : [...(OVERWRITE_DIVERGED ? [] : gcPlan.divergedHeld), ...gcPlan.declaredHeld, ...gcPlan.unknownBaseHeld, ...gcResult.held];
    for (const line of renderGcReport({ gcPlan, gcResult, retiredHeld, overridesPath: OVERRIDES_PATH, colors: { R, Y, D, X } })) console.log(line);
    for (const b of blockRun.reconcile({ retired: new Set(gcPlan.declaredHeld) })) { console.log(`  ${R}ERR${X}  ${OVERRIDES_PATH} ${b.message}`); repoErrors++; totalErrors++; }
    if (gcResult.failed.length || gcPlan.unsafeKeys.length || gcSkipped) { repoErrors++; totalErrors++; }

    // ── Commit point: write per-consumer manifest with layout: 'isolated' ──
    //
    // This is the OWNERSHIP RECORD, not bookkeeping. Files are already on disk
    // by now; if this write does not land, they exist with nobody claiming
    // them — and the next run classifies each as an unowned collision and
    // aborts the WHOLE target, so the consumer silently stops receiving every
    // future update. A failure here is therefore a failed sync, not a warning.
    let keepJournal = false;   // a failed write with no prior base must stay adoptable next run
    // Declared outside the try so the post-condition below can read the map
    // that was actually written, rather than re-deriving it from the manifest
    // on disk — re-reading would test the file parser, not the delivery.
    let consumerFileMapForCheck = {};
    if (!DRY_RUN) {
      try {
        // For consumer-side: compute hashes of the actual DESTINATION files
        // (post-rewrite). The source-side `.sync-manifest.json` produced
        // earlier is independent and stays.
        // Paths we did NOT write this run: refused (consumer content we must
        // not clobber), held (a declared override), or FAILED (an ERR above —
        // hashing those bytes would launder one-time consent into a standing
        // base; verified 2026-10-13, docs/plans/sync-to-repos-failure-honesty.md).
        //
        // **The manifest records what WE last wrote, and for these we wrote
        // nothing.** Hashing the bytes on disk here would record the CONSUMER's
        // content as our base — and the base is exactly what
        // `classifyAgainstBase` compares against, so the very next sync would
        // read `disk === base`, classify PRISTINE, and overwrite freely. The
        // refusal would protect once and then erase its own evidence.
        //
        // That is not hypothetical: it shipped on 2026-08-29 and reverted the
        // 16 SKILL.md of the consumer whose report prompted this whole
        // mechanism. The first sync refused them (Errors: 1, nothing written)
        // and then recorded their bytes as the base; the next sync overwrote
        // all 16 as an ordinary update, receipt reading `divergenceRefused: 0`.
        // The e2e test missed it because it only ever ran ONE sync after
        // diverging — a guard whose second invocation is inert looks identical
        // to a working one until you invoke it twice.
        //
        // So: carry the PRIOR entry forward, and omit the path entirely when
        // there was none (we have still never written it, and inventing a base
        // is what caused this).
        const notWrittenByUs = new Set([
          ...divergenceRefusals.map((d) => d.path),
          ...receiptOverridesHeld.map((h) => h.path),
          ...failedWrites, ...skippedWrites,
        ]);
        // Pure selection (lib/sync-gc.mjs `selectManifestBases`): a WRITTEN path takes the hash of the bytes just written, never a
        // re-read of the disk; a path we did not write carries its PRIOR entry forward while it is still there (carrying one for an
        // absent destination makes the manifest assert delivery of something the consumer does not have), and a failed write with no
        // base keeps the journal. A path in neither set is omitted: a base is never invented (verified 2026-08-29: recording the
        // consumer's bytes as our base laundered one-time consent into a standing base and reverted 16 SKILL.md).
        const { files: consumerFileMap, keepJournal: keepJournalNow } = selectManifestBases({
          intendedDests, notWrittenByUs, writtenHash, failedWrites,
          carriedFor: (rel) => priorFiles[rel] ?? (priorLayout === 'legacy' ? priorFiles[intendedWrites.get(rel)] : undefined),
          // Drop a carried base only on CONFIRMED absence: an existence probe that could not look (an inaccessible ancestor) is not "gone".
          stillThere: (rel) => mayStillExist(path.join(repo.path, rel)),
          mayStillExist: (rel) => mayStillExist(path.join(repo.path, rel)),
        });
        if (keepJournalNow) keepJournal = true;
        Object.assign(consumerFileMap, carriedForFailedDeletions([...gcResult.failed, ...(gcResult.pruneFailed ?? []).map((f) => ({ path: f.file, retry: true })),
          ...(gcSkipped ? [...gcPlan.deletions, ...gcPlan.divergedHeld, ...gcPlan.declaredHeld, ...gcPlan.unknownBaseHeld, ...gcPlan.probeFailed.map((f) => f.path)] : retiredHeld).map((p) => ({ path: p }))], priorFiles,
          (rel) => mayStillExist(path.join(repo.path, rel))));
        // Field-ownership contract (which fields describe the consumer vs the
        // source) lives in `buildConsumerManifest` — extracted so it is
        // testable; the inline literal this replaced could not be exercised by
        // any test, which is how `commitSha: null` survived unguarded.
        const consumerManifest = buildConsumerManifest({
          generatedAt: new Date().toISOString(),
          repo: 'Lbstrydom/claude-engineering-skills',
          sourceGitMeta, mcpManagedServers: repo.files.includes('.mcp.json') ? mcpPlan.names : null,
          files: consumerFileMap,
          // null (git unavailable) propagates as "not determined" rather than
          // collapsing to clean — `.some()` on a null set would be exactly the
          // silent false-negative this field exists to remove.
          sourceDirty: sourceDirtyPaths === null
            ? null
            : repo.files.some((srcRel) => sourceDirtyPaths.has(srcRel)),
        });
        priorManifestPath = writeConsumerFile(repo.path, LAYOUT_CONSTANTS.MANIFEST_PATH, JSON.stringify(consumerManifest, null, 2) + '\n');
        manifestWritten = true;
        consumerFileMapForCheck = consumerFileMap;
        // The COMMITTED ownership sidecar, derived from the same destination
        // set the manifest describes. It exists because the manifest is
        // gitignored and two synced surfaces (`.claude/hooks/**`,
        // `.claude/skills/**`) are neither gitignored nor banner-marked in a
        // consumer, so nothing in a fresh clone could answer "is this file mine
        // to fix?". Rationale in lib/sync-owned-sidecar.mjs. Best-effort like
        // the watermark below: it is diagnostic metadata, and a failure here
        // must not fail a sync whose payload landed.
        try {
          writeConsumerFile(repo.path, OWNED_SIDECAR_RELATIVE_PATH, JSON.stringify(buildOwnedSidecar(Object.keys(consumerFileMap)), null, 2) + '\n');
        } catch (err) {
          console.log(`  ${Y}ownership sidecar write failed${X} ${D}(consumers cannot tell upstream-owned files apart offline): ${err.message?.slice(0, 80)}${X}`);
        }
        // High-water mark for rollback detection (see the check at read time).
        // Written only after the manifest actually landed, so it never claims
        // ownership of a record that does not exist. A failure here degrades
        // detection on the NEXT run but must not fail a sync that succeeded.
        try {
          writeConsumerFile(repo.path, LAYOUT_CONSTANTS.OWNERSHIP_WATERMARK, JSON.stringify({
            generatedAt: consumerManifest.generatedAt,
            fileCount: Object.keys(consumerFileMap).length,
          }, null, 2) + '\n');
        } catch (err) {
          console.log(`  ${Y}watermark write failed${X} ${D}(rollback detection degraded next run): ${err.message?.slice(0, 80)}${X}`);
        }
      } catch (err) {
        console.log(`  ${R}manifest write FAILED${X}: ${err.message?.slice(0, 120)}`);
        console.log(`    ${D}files were written but are now unowned; the in-progress journal is`);
        console.log(`    kept so the next run adopts them. Re-run sync to reconcile.${X}`);
        repoErrors++; totalErrors++;
      }
    }

    // ── Post-condition: the manifest must describe what is ON DISK ────────
    //
    // Everything above reports what this run DID. This asks the different
    // question — what the consumer now HAS — because the two drift apart
    // between runs and only one direction was ever checked (the mirror image,
    // a file on disk the manifest lost, is re-adopted by content above).
    // See `findUndeliveredEntries` for the measured incident.
    //
    // Counted as a target error so the exit code carries it: a sync that ends
    // with the consumer missing files this repo believes it delivered has not
    // succeeded, and `Errors: 0` over that state is the false-green this
    // check exists to remove. It does NOT re-write them — the next sync
    // already re-delivers an absent destination as `new`, and the one case
    // where it would not be a re-delivery is a file the consumer deleted
    // deliberately (the same reason GC only ADVISES on an orphaned tracked
    // path).
    if (!DRY_RUN && manifestWritten) {
      const undelivered = findUndeliveredEntries(consumerFileMapForCheck, {
        exists: (rel) => fs.existsSync(path.join(repo.path, rel)),
      });
      if (undelivered.length) {
        console.log(`  ${R}UNDELIVERED${X} ${undelivered.length} file(s) the manifest claims are NOT on disk:`);
        for (const rel of undelivered.slice(0, 20)) console.log(`    ${R}absent${X}  ${rel}`);
        if (undelivered.length > 20) console.log(`    ${D}... ${undelivered.length - 20} more${X}`);
        console.log(`    ${D}This consumer is missing content this sync recorded as delivered.${X}`);
        console.log(`    ${D}Most likely something removed them after the write (they arrive UNTRACKED${X}`);
        console.log(`    ${D}in a consumer that tracks the destination). Re-run the sync to re-deliver;${X}`);
        console.log(`    ${D}if it recurs, find what is deleting them before trusting any later sync.${X}`);
        repoErrors++; totalErrors++;
      }
    }

    // ── Retire the old installer's stale copilot-instructions block (never throws).
    // Its edit to a (usually tracked) consumer file is recorded in the receipt
    // below — a console line alone left it unattributable (upstream aac80849).
    const legacyRetirement = retireLegacyCopilotBlock(repo.path, { dryRun: DRY_RUN });
    for (const note of legacyRetirement.notes) console.log(`  ${Y}legacy${X} ${note}`);
    const receiptLegacyRetired = legacyRetirement.retired ? [legacyRetirement.retired] : [];

    // ── Self-heal: untrack files now covered by a managed runtime-output
    // pattern. A .gitignore rule never untracks an already-committed file, so a
    // runtime output committed before its pattern existed would churn forever.
    // Scoped STRICTLY to UNTRACK_PATTERNS — deliberately NARROWER than the
    // ignore block (see the constant's note: ignoring is safe to broaden,
    // untracking is destructive and acts on committed files) —
    // and each candidate is re-confirmed via `git check-ignore`, so a
    // consumer's own file can never be swept. Idempotent + best-effort (a git
    // failure must never abort the sync). Honoured in dry-run (logs only).
    try {
      const untracked = untrackNewlyIgnored(repo.path, UNTRACK_PATTERNS, { dryRun: DRY_RUN });
      if (untracked.length) {
        const verb = DRY_RUN ? 'would untrack' : 'untracked';
        console.log(`  ${Y}↳ ${verb} ${untracked.length} now-ignored runtime file(s)${X} ${D}(git rm --cached; commit in the consumer to finish):${X}`);
        for (const f of untracked.slice(0, 8)) console.log(`    ${D}${f}${X}`);
      }
    } catch (err) {
      console.log(`  ${Y}↳ untrack-newly-ignored skipped${X}: ${err.message?.slice(0, 100)}`);
    }

    // ── Last step: delete the in-progress journal — ONLY if the ownership
    // record actually landed.
    //
    // The journal IS the recovery mechanism: next run treats its destinations
    // as `ownedByInterruptedRun`, so a sync that copied files but never
    // recorded them self-heals. Deleting it unconditionally destroyed that
    // evidence precisely when it was needed, turning a transient write failure
    // into a permanent unowned-collision that aborts every subsequent sync to
    // that consumer. Keeping it costs one stale file; deleting it early costs
    // the consumer every future update.
    // Also kept when a write FAILED on a file owned only through this run's
    // adoption (no prior base): the journal is then its only ownership record.
    if (!DRY_RUN && manifestWritten && !keepJournal) {
      removeConsumerFile(repo.path, LAYOUT_CONSTANTS.IN_PROGRESS_JOURNAL); // a failure leaves it dangling: the next run reconciles
    }

    // ── Divergence refusals — the loud half of the guard ───────────────────
    //
    // These destinations were NOT written: each carries consumer changes made
    // since our last sync, and overwriting one would revert work the consumer's
    // own history vouches for. The rest of the target is fully synced; the run
    // still fails, because a partial sync reported as success is how the
    // silence started.
    if (divergenceRefusals.length) {
      for (const line of formatRefusalReport(divergenceRefusals, {
        repoPath: repo.path, receiptPath: RECEIPT_PATH, overridesPath: OVERRIDES_PATH, colors: { R, Y, D, X },
      })) console.log(line);
      refused.add(divergenceRefusals); // not an error (the rest of the target synced), but it still fails the run: see the exit code
    }

    // ── In-repo trace ─────────────────────────────────────────────────────
    // The manifest is gitignored, which is exactly why the 2026-08-29 reversion
    // left no evidence. This receipt is COMMITTED: a reviewer sees a sync in the
    // diff, and CI can read it without any of our machinery (it reaches linked
    // worktrees, which the gitignored manifest never does).
    //
    // APPEND-ONLY (v2): the new entry is PREPENDED to whatever is already on
    // disk. The sync does not commit, so a record is only durable once a human
    // commits it — and a second sync inside that window used to overwrite the
    // first's lists outright (upstream report `1fb43574`). Prepending makes a
    // concurrent session's sync additive instead of destructive.
    if (!DRY_RUN) {
      try {
        const entry = buildReceiptEntry({
          syncedAt: new Date().toISOString(),
          source: {
            repo: 'Lbstrydom/claude-engineering-skills',
            branch: sourceGitMeta?.branch ?? null,
            commitSha: sourceGitMeta?.commitSha ?? null,
            sourceDirty: sourceDirtyPaths === null
              ? null
              : repo.files.some((srcRel) => sourceDirtyPaths.has(srcRel)),
          },
          created: receiptCreated,
          updated: receiptUpdated,
          gcDeleted: gcResult.deleted,
          overridesHeld: receiptOverridesHeld,
          divergedOverwritten: receiptDivergedOverwritten,
          divergenceRefused: divergenceRefusals,
          legacyRetired: receiptLegacyRetired,
          retiredHeld: retiredForReceipt({ gcPlan, gcResult, retiredHeld, gcSkipped }),
          ...blockRun.receipt(),
          unchanged: repoUnchanged,
        });
        // commitReceipt re-reads the record at commit time (an external git operation during the run is detected, not
        // overwritten) and a failure is a TARGET ERROR: the rollback guard reads this record.
        const committed = commitReceipt({
          start: priorReceipt, entry,
          read: () => readConsumerJson(repo.path, RECEIPT_PATH),
          write: (text) => writeConsumerFile(repo.path, RECEIPT_PATH, text),
        });
        if (committed.outcome === 'unsupported') {
          // A NEWER bundle wrote this file; rewriting it would destroy a record this code cannot read.
          console.log(`  ${Y}receipt not written${X} ${D}(${RECEIPT_PATH} is version ${committed.version}, newer than this bundle's v${RECEIPT_VERSION}; sync from a current bundle)${X}`);
        } else if (committed.error) {
          console.log(`  ${R}receipt ${committed.outcome}${X} ${D}${committed.reason}${X}`);
          repoErrors++; totalErrors++;
        }
        if (committed.receipt) {
          console.log(`  ${D}receipt${X} ${RECEIPT_PATH} updated ${D}(commit it — it is the in-repo record that this sync ran`
            + `${committed.kept > 0 ? `; ${committed.kept} earlier sync${committed.kept === 1 ? '' : 's'} kept` : ''})${X}`);
        }
      } catch (err) {
        // Advisory: the trace failing must not fail a sync that succeeded, but
        // it must never be silent either — a missing trace is the condition
        // this whole mechanism exists to end.
        console.log(`  ${R}receipt failed${X} ${D}(this sync left no in-repo trace): ${err.message?.slice(0, 100)}${X}`);
        repoErrors++; totalErrors++;
      }
    }

    // Record the receipt + sidecar's own hashes too (patchManifestWithExtraHashes's header, /audit-code round 2 M1). The SAME list gc
    // skips (SYNC_RUN_ARTIFACTS): recorded here, they are in the next run's prior manifest without being payload, and are no orphans.
    if (!DRY_RUN && manifestWritten) patchManifestWithExtraHashes(priorManifestPath, SYNC_RUN_ARTIFACTS.map((rel) => ({ rel, abs: path.join(repo.path, rel) })));
    } finally { await lock?.release(); } // awaited: the file must be gone before this target is done
    const parts = [];
    if (repoNew > 0) parts.push(`${G}+${repoNew} new${X}`);
    if (repoUpdated > 0) parts.push(`${Y}~${repoUpdated} updated${X}`);
    if (repoUnchanged > 0) parts.push(`${D}${repoUnchanged} unchanged${X}`);
    if (repoRemaps > 0) parts.push(`${D}${repoRemaps} remapped${X}`);
    if (repoRewrites > 0) parts.push(`${D}${repoRewrites} rewritten${X}`);
    if (repoGcDeletions > 0) parts.push(`${D}${repoGcDeletions} gc-deleted${X}`);
    if (receiptOverridesHeld.length > 0) parts.push(`${D}${receiptOverridesHeld.length} held${X}`);
    // Reported, never silent. It is not an error — the sync absorbs it — but a
    // non-zero count means two checkouts of THIS repo disagree on line endings,
    // and that is the condition that used to block a whole target.
    if (repoEolOnly > 0) parts.push(`${D}${repoEolOnly} eol-only${X}`);
    if (divergenceRefusals.length > 0) parts.push(`${R}${divergenceRefusals.length} diverged${X}`);
    if (repoErrors > 0) parts.push(`${R}${repoErrors} errors${X}`);
    console.log(`  ${parts.join('  ')}`);

    const safeLine = !DRY_RUN && describeSafeToCommit({ created: receiptCreated, updated: receiptUpdated,
      sidecarWritten: manifestWritten, statusCliRel: sourceRelToDestRel('scripts/sync-status.mjs'), repoRoot: repo.path }, { G, D, X });
    if (safeLine) console.log(safeLine);

    // Surface genuinely-unresolved imports — a path-like specifier the graph
    // walker could not resolve is a real missing dependency that would crash
    // the consumer repo at runtime. Non-fatal (it may be a deliberate
    // optional-dep guard), but loud so it doesn't go unnoticed.
    const missing = realMissingDeps(repo.unresolved);
    if (missing.length) {
      console.log(`  ${Y}⚠ ${missing.length} unresolved import(s)${X} ${D}— possible missing dependency:${X}`);
      for (const m of missing.slice(0, 8)) {
        console.log(`    ${D}${m.from} → ${m.specifier}${X}`);
      }
    }

    // Post-sync deps: install what is ABSENT (ensureAuditDeps, idempotent), then name required packages
    // present but UNDECLARED — presence alone let picomatch crash storyline once pnpm pruned it. Warned only.
    if (!DRY_RUN) {
      try {
        ensureAuditDeps(repo.path, { dryRun: false, quiet: false });
      } catch (err) {
        console.log(`  ${R}deps check failed${X}: ${err.message?.slice(0, 120)}`);
      }
    }
    const depDecl = reportDeclaredBundleDeps(repo.path, path.join(SOURCE_ROOT, 'scripts'), { Y, D, X });
    console.log(depDecl.lines.join('\n'));
    if (depDecl.summary) undeclaredDeps.push(`${repo.name}: ${depDecl.summary}`);
    const hyd = circularHydrateEntry(repo.name, repo.path);
    if (hyd) circularHydrate.push(hyd);

    // Post-sync setup check — skip in dry-run (nothing was written)
    if (!DRY_RUN) {
      try {
        execFileSync(process.execPath, [path.join(SOURCE_ROOT, 'scripts/check-setup.mjs'), '--repo-path', repo.path],
          { stdio: 'inherit', timeout: 30000, windowsHide: true });
      } catch {
        // check-setup exits 1 on failures — already printed the report, just continue
      }
    }

    // First-sync skills fit-check — fires once per consumer when the
    // sentinel report (`.skills-fit-check.json` in the consumer root) is
    // absent. Subsequent syncs skip it silently; adopters re-run any time
    // with `npm run skills:fit-check`. Best-effort, never blocks sync.
    if (!DRY_RUN) {
      const fitCheckSentinel = path.join(repo.path, '.skills-fit-check.json');
      if (!fs.existsSync(fitCheckSentinel)) {
        console.log('');
        console.log(`  ${B}First sync — running skills fit-check${X}`);
        try {
          execFileSync(process.execPath, [path.join(SOURCE_ROOT, 'scripts/skills-fit-check.mjs'), '--repo-root', repo.path],
            { stdio: 'inherit', timeout: 15000, windowsHide: true });
        } catch {
          // Advisory diagnostic — never block the sync flow.
        }
      }
    }
    console.log('');
  }

  // Summary
  console.log('─'.repeat(40));

  // Say where the target LIST came from, before any count. `N/N reached` is
  // true by construction — it counts the list it was handed — so no count can
  // ever reveal a list that was silently short. The private registry is
  // gitignored and therefore absent from every linked worktree, which is
  // exactly how a private consumer went stale under a green summary
  // (2026-08-28, shipping bc6487f6). Reported in BOTH branches: a dry run is
  // precisely when an operator is checking who they are about to reach.
  // Printed only when it is NOT the ordinary same-checkout case, so the common
  // run stays quiet.
  const registryStatus = localRegistryStatus();
  if (registryStatus.source === 'main-checkout') {
    console.log(
      `  ${D}Private consumer registry read from the MAIN checkout `
      + `(this worktree has none): ${registryStatus.path}${X}`,
    );
  }

  for (const line of describeRunSummary({
    dryRun: DRY_RUN, targetCount: targetRepos.length, totalSkipped, totalErrors, totalNew, totalUpdated, totalUnchanged,
    refused: refused.snapshot(),
    unmeasured: describeUnmeasuredTargets(unmeasuredTargets, { dryRun: DRY_RUN, targetCount: targetRepos.length }, { Y, D, X }),
    hookLines: DRY_RUN ? [] : hookEpilogueLines(targetRepos), circularHydrate,
  }, { R, G, Y, D, X })) console.log(line);

  if (priorUpstream.stats.renderFailures) console.log(`${Y}⚠ ${priorUpstream.stats.renderFailures} earlier upstream version(s) could not be rendered${X} ${D}— a diverged file whose only evidence was such a version is refused as before; a renderer regression would look like this${X}`);
  if (priorUpstream.stats.exhausted) console.log(`${Y}⚠ prior-upstream history lookup budget exhausted${X} ${D}— later diverged files were refused as before; re-run after resolving the first ones${X}`);
  if (undeclaredDeps.length) console.log(`${Y}⚠ undeclared required bundle packages${X} ${D}(per consumer; each line above names the command):${X}\n  ${undeclaredDeps.join('\n  ')}`);
  // D2b — sync-time shared-cloud-config trigger. Skip on dry-run, errors,
  // non-TTY, or --no-prompt. Silent on `already_current`; prompts on
  // create/update divergence. Never overwrites without operator Y.
  // Plan: docs/plans/shared-cloud-config.md §2 #5.
  // Gemini-r3 G2: stdin.isTTY added to the gate. stdout-only is unsafe in
  // CI pipelines where stdout is a pseudo-TTY (e.g. wrapped by a job
  // runner) but stdin is closed/piped — the readline prompt would hang
  // forever. Both streams must be interactive for the prompt to be safe.
  if (!DRY_RUN && totalErrors === 0 && refused.snapshot().total === 0 && process.stdout.isTTY && process.stdin.isTTY && !NO_PROMPT) {
    try {
      await maybePromptSharedCloudUpdate({ sourceRepoDir: SOURCE_ROOT, stdio: process.stderr });
    } catch (err) {
      // Trigger is advisory — never fail the sync over it.
      process.stderr.write(`[sync] shared-cloud-config trigger errored: ${err.message}\n`);
    }
  }

  // Dashboard reference page is no longer committed (2026-06): it embedded a
  // "built from <SHA>" banner, so rebuilding it on every push only ever
  // re-dirtied a tracked file that the hook never committed — perpetual churn
  // for an artifact nobody reads from git. It's now a local-only build (Category
  // A, gitignored), rebuilt on demand by `npm run dashboard` (serve rebuilds
  // both pages). No pre-push rebuild needed. See docs/plans/local-dashboard.md
  // §2.1 addendum + .gitignore.

  await finishAndExit(syncExitCode(totalErrors, refused.snapshot().total));   // drain first: the summary above is the last thing a piped run sees
}

async function maybePromptSharedCloudUpdate({ sourceRepoDir, stdio }) {
  const { assessSharedCloudConfig, runSetupCloud, OUTCOMES } =
    await import('./lib/shared-cloud-config.mjs');
  const assessment = assessSharedCloudConfig({ sourceRepoDir });

  // Silent on `already_current` — operator only sees output when actionable.
  if (assessment.outcome === OUTCOMES.ALREADY_CURRENT) return;

  // Misconfigured → one-line advisory, never blocks sync.
  if (assessment.outcome === OUTCOMES.MISCONFIGURED) {
    stdio.write(
      `\n[sync] shared cloud config: ${assessment.reason} — skipping ` +
      `(run \`npm run setup:cloud\` for details)\n`
    );
    return;
  }

  // CREATED or UPDATED — delegate to lib's runSetupCloud, with a readline
  // prompt scoped to the sync flow.
  const prompt = createConfirmPrompt({ output: stdio }); // always settles: EOF/Ctrl-D declines instead of hanging
  stdio.write('\n');
  await runSetupCloud({ prompt, sourceRepoDir, stdio, autoYes: false });
}

// Test seam — exposes the sync-time D2b trigger helper so behaviour
// tests can drive it directly instead of regex-asserting source text, PLUS
// the entry-point arrays themselves. sync-inventory.mjs hand-maintains a
// mirror of these (a library seam that can't import this CLI module without
// running its own main() logic at import time — see its header), and that
// mirror silently drifted from this, the authoritative list, for months
// (four maintenance-checks entries missing entirely). Exporting the raw
// arrays here lets a test diff them against sync-inventory.mjs's own
// `_internals` export instead of trusting the "keep in lock-step" comments.
export const _internals = Object.freeze({
  maybePromptSharedCloudUpdate, classifyConsumerRuntime, assessConsumerAzureEmbed,
  extractLiveSkillNames, inspectTargetSkillSurfaces, decideShadowFailure,
  scrubAmbientGitEnv,
});

// Only execute when invoked as a script — compared on CANONICAL paths, so a
// run through a symlink/junction is not silently a no-op (lib/cli-entry.mjs).
// When imported by a test, main() does not run and clobber consumer repos.
if (isInvokedAsScript(import.meta.url)) {
  main().catch((err) => {
    // A usage mistake is not a crash: print the flag diagnostic alone (no stack)
    // and exit 2, matching the other guarded CLIs. Burying "unknown flag
    // --dry-runn" under a stack trace is how an operator concludes the tool is
    // broken and re-runs it WITHOUT the flag — which is the real sync.
    if (err instanceof ArgvError || err?.code === 'ARGV_ERROR') {
      process.stderr.write(`${err.message}\n`);
      process.exit(2);
    }
    process.stderr.write(`sync-to-repos: fatal: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}
