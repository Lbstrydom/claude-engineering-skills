/**
 * @fileoverview The sync's end-of-run VERDICT, as lines — the one place that decides what a run is allowed to claim.
 *
 * Extracted from `sync-to-repos.mjs` because the verdict had become two concerns in two files: the counts and the green/amber/red
 * line here, and the UNMEASURED label that `describeUnmeasuredTargets` (lib/sync-base-lag.mjs) now owns. A verdict split across a
 * CLI body and a library is a verdict nobody can read whole, and that file is over the file-size ratchet's governed limit — the
 * same two reasons `describeSafeToCommit` sits in `lib/sync-status.mjs` rather than inline.
 *
 * PURE: takes a tally, returns lines. It prints nothing and reads no globals, so every branch — including the two that must NOT
 * read as success — is assertable without running a sync.
 *
 * @module scripts/lib/sync-run-summary
 */

import { CONSUMER_HYDRATE_NPM_SCRIPT, HYDRATE_BOOTSTRAP_DEST } from './worktree-preflight.mjs';
// Re-exported so the sync CLI (over the file-size ratchet) takes one import for the summary's producer and its consumer.
export { circularHydrateEntry } from './worktree-preflight.mjs';

/**
 * Lines naming consumers whose `skills:hydrate` is circular (runs a file inside the gitignored `scripts/.claude-skills/`), with the
 * doctor probe's fix. PURE. Printed, never applied: package.json is the consumer's.
 *
 * @param {Array<{name: string, circular: string[]}>} entries
 * @param {{Y?: string, D?: string, X?: string}} [colors]
 * @returns {string[]}
 */
export function describeCircularHydrate(allEntries, colors = {}) {
  const { Y = '', D = '', X = '' } = colors;
  const entries = (allEntries ?? []).filter((e) => e.circular?.length);
  return [...describeCircularOnly(entries, { Y, D, X }), ...describeStamplessHydrate(allEntries, { Y, D, X }),
    ...describeBootstrapHydrate(allEntries, { Y, D, X })];
}

/**
 * Lines naming consumers whose `skills:hydrate` copies the tooling but never the bundle stamp (a pre-stamp copy of the
 * canonical entry): every worktree it hydrates is stampless, and fleet / upstream reports cannot tell its version. PURE.
 * Printed, never applied: package.json is the consumer's.
 * @param {Array<{name: string, stampless?: string[]}>} allEntries
 */
export function describeStamplessHydrate(allEntries, { Y = '', D = '', X = '' } = {}) {
  const entries = (allEntries ?? []).filter((e) => e.stampless?.length);
  if (!entries.length) return [];
  return [
    `${Y}⚠ stampless skills:hydrate${X} ${D}(doctor probe hydration/remedy-missing) — it copies scripts/.claude-skills/ but never scripts/.sync-manifest.json, so every worktree it hydrates has no bundle stamp:${X}`,
    ...entries.map((e) => `  ${e.name}: ${e.stampless.map((n) => `"${n}"`).join(', ')}`),
    `  ${D}Replace the entry in each consumer's package.json (not edited here) with:${X}`,
    `  ${CONSUMER_HYDRATE_NPM_SCRIPT}`,
  ];
}

/**
 * The tracked-bootstrap verdicts: a retired inline one-liner (`outdated`), an entry whose bootstrap file is absent
 * (`bootstrapMissing`), and one a worktree made from HEAD would not get (`bootstrapUncommitted`, the normal state
 * right after a sync until the consumer commits). PURE. Printed, never applied.
 * @param {Array<{name: string, outdated?: string[], bootstrapMissing?: string[], bootstrapUncommitted?: string[]}>} allEntries
 */
export function describeBootstrapHydrate(allEntries, { Y = '', D = '', X = '' } = {}) {
  const block = (key, head, tail) => {
    const entries = (allEntries ?? []).filter((e) => e[key]?.length);
    if (!entries.length) return [];
    return [`${Y}⚠ ${head}${X}`, ...entries.map((e) => `  ${e.name}: ${e[key].map((n) => `"${n}"`).join(', ')}`), ...tail];
  };
  const replace = [`  ${D}Replace the entry in each consumer's package.json (not edited here) with:${X}`, `  ${CONSUMER_HYDRATE_NPM_SCRIPT}`];
  return [
    ...block('outdated', `outdated skills:hydrate${X} ${D}(doctor probe hydration/remedy-missing) - a retired inline one-liner: it hydrates without a valid bundle stamp and copies and deletes through links:`, replace),
    ...block('bootstrapMissing', `skills:hydrate runs ${HYDRATE_BOOTSTRAP_DEST}, which is absent${X} ${D}(doctor probe hydration/remedy-missing):`,
      [`  ${D}Re-sync to write it, then commit it.${X}`]),
    ...block('bootstrapUncommitted', `skills:hydrate is not committed${X} ${D}- a worktree made from HEAD does not get ${HYDRATE_BOOTSTRAP_DEST} or the entry:${X}`,
      [`  ${D}Commit both ${HYDRATE_BOOTSTRAP_DEST} (the sync writes it) and the package.json "skills:hydrate" entry (the sync never edits package.json) in each consumer.${X}`]),
  ];
}

function describeCircularOnly(entries, { Y = '', D = '', X = '' } = {}) {
  if (!entries?.length) return [];
  return [
    `${Y}⚠ circular skills:hydrate${X} ${D}(doctor probe hydration/remedy-missing) — it runs a file inside the gitignored scripts/.claude-skills/ it exists to copy, so it dies on MODULE_NOT_FOUND in a fresh worktree:${X}`,
    ...entries.map((e) => `  ${e.name}: ${e.circular.map((n) => `"${n}"`).join(', ')}`),
    `  ${D}Replace the entry in each consumer's package.json (not edited here) with:${X}`,
    `  ${CONSUMER_HYDRATE_NPM_SCRIPT}`,
  ];
}

/**
 * Divergence refusals across a run, by reason. The sync used to count a target's whole refusal block as ONE error, so nine refusals
 * printed `Errors: 1` (upstream report 137f312d); this keeps the real count and kind for `describeRunSummary`'s `refused`.
 * @returns {{add: (refusals: Array<{reason: string}>) => void, snapshot: () => {total: number, byReason: Record<string, number>}}}
 */
export function createRefusalTally() {
  const byReason = new Map();
  return {
    add(refusals) { for (const r of refusals) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + 1); },
    snapshot() {
      return { total: [...byReason.values()].reduce((a, b) => a + b, 0), byReason: Object.fromEntries([...byReason].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
    },
  };
}

/**
 * The process exit code of a sync: 1 when ANY error was counted (a shadow failure, a failed write, an aborted target, ...) OR any
 * divergence refusal was counted, else 0. One function so both signals are explicit at the single call site: refusals are no
 * longer folded into `totalErrors` (upstream report 137f312d), and an exit that read only `totalErrors` would silently turn a
 * partly-refused sync green.
 * @param {number} totalErrors @param {number} refusedTotal
 * @returns {0|1}
 */
export function syncExitCode(totalErrors, refusedTotal) {
  return totalErrors > 0 || refusedTotal > 0 ? 1 : 0;
}

/**
 * @param {{
 *   dryRun: boolean, targetCount: number, totalSkipped: number, totalErrors: number,
 *   totalNew: number, totalUpdated: number, totalUnchanged: number,
 *   refused?: {total: number, byReason: Record<string, number>},
 *   unmeasured: {verdict: string|null, lines: string[]},
 *   hookLines?: string[],
 *   circularHydrate?: Array<{name: string, circular: string[]}>,
 * }} tally `unmeasured` is `describeUnmeasuredTargets`'s result, already coloured by the caller.
 * @param {{R?: string, G?: string, Y?: string, D?: string, X?: string}} [colors] — ANSI codes, caller's own
 * @returns {string[]}
 */
export function describeRunSummary(tally, { R = '', G = '', Y = '', D = '', X = '' } = {}) {
  const {
    dryRun, targetCount, totalSkipped, totalErrors, totalNew, totalUpdated, totalUnchanged,
    unmeasured, hookLines = [], circularHydrate = [], refused = { total: 0, byReason: {} },
  } = tally;
  // Divergence refusals by their REAL count and kind (upstream report 137f312d: nine refusals once printed as `Errors: 1`,
  // because the refusal block counted one error per target). They are not errors - the rest of the target synced - but the run
  // still fails on them, so they are never folded into a green line.
  const refusedText = `Refused: ${refused.total}`
    + (refused.total ? ` (${Object.entries(refused.byReason).map(([reason, n]) => `${reason} ${n}`).join(', ')})` : '');
  const out = [];
  if (dryRun) {
    out.push(unmeasured.verdict ?? `${Y}DRY RUN complete${X} — no files written`);
    out.push(`  Would create: ${totalNew}  update: ${totalUpdated}  unchanged: ${totalUnchanged}  ${refusedText.replace('Refused', 'would refuse')}`);
    out.push(...unmeasured.lines, ...describeCircularHydrate(circularHydrate, { Y, D, X }));
    if (totalNew + totalUpdated > 0) out.push(`\nRun without --dry-run to apply.`);
    return out;
  }
  const reached = targetCount - totalSkipped;
  if (totalErrors > 0) {
    out.push(`${R}Sync completed with errors${X}`);
  } else if (refused.total > 0) {
    out.push(`${R}Sync completed with ${refused.total} refused file(s)${X} — not overwritten; each target's REFUSED block names the remedy`);
  } else if (reached === 0) {
    // NOT the green line. A run that resolved no target at all propagated nothing, and saying "Sync complete" for it is the false
    // green that hid the worktree-anchoring bug: a push printed success having written to zero consumers (2026-07-30). Still exit
    // 0 — a machine that simply has not checked out the maintainer's consumers is a legitimate state, not an error, and nagging
    // every public cloner on every push would be worse.
    out.push(`${Y}Sync reached no consumer${X} — ${totalSkipped} target(s) skipped, nothing propagated`);
  } else {
    out.push(`${G}Sync complete${X}`);
  }
  out.push(...unmeasured.lines);
  out.push(
    `  Targets: ${reached}/${targetCount} reached`
    + (totalSkipped ? ` (${totalSkipped} skipped)` : '')
    + `  Created: ${totalNew}  Updated: ${totalUpdated}  Unchanged: ${totalUnchanged}  ${refusedText}  Errors: ${totalErrors}`,
  );
  // Hook-refresh reminder (reference-integrity-gate Cluster C, R2-H3/R16): the pre-push audit hook is versioned and refreshes on
  // `hooks:install`, but sync does not re-install git hooks (opt-in, per-consumer). A consumer running an older hook body picks up
  // the v2 Status-aware plan selection only after a re-install — a strict improvement, never a regression (worst case = today's
  // behaviour). Surfaced, not auto-run, so we never clobber an operator hook.
  //
  // The `--` before `--target` is load-bearing, not style. Without it npm eats `--target` as its own config and forwards the VALUE
  // as a bare positional, which the script ignores — so `hooks:install` written WITHOUT the `--` (the one-token form that
  // `npm-args:gate` refuses, which is why it is described here rather than quoted) silently installs into EVERY consumer repo
  // instead of one. Verified 2026-07-20: the no-`--` form reports both wine-cellar-app and ai-organiser; the `--`
  // form reports only the named repo. Same "silently did more than you asked" family as the unknown-flag gate, which cannot catch
  // it because the flag never reaches argv at all.
  out.push(`  ${D}If a consumer uses the pre-push audit hook, re-run \`npm run hooks:install -- --target <name>\` to pick up bundle hook changes.${X}`);
  // Per consumer, read-only (the effective hook as git resolves it): which ones are actually stale, and the exact command.
  out.push(...hookLines.map((line) => `  ${Y}hook${X}  ${line}`));
  out.push(...describeCircularHydrate(circularHydrate, { Y, D, X }));
  return out;
}
