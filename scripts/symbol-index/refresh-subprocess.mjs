/**
 * @fileoverview Subprocess execution for `refresh.mjs`: the extract →
 * summarise → embed pipeline, plus 8b timed-out-full recovery.
 *
 * Extracted from `refresh.mjs` (docs/plans/tiered-pipeline-refresh-god-module-decomposition.md).
 *
 * @module scripts/symbol-index/refresh-subprocess
 */

// `fs`/`os` were dropped when manifest creation moved to files-manifest.mjs —
// this module no longer touches the filesystem directly. `path` stays for the
// sibling-script resolution below.
import path from 'node:path';
import { runJsonLinesAsyncStrict, SUBPROC_ERROR_CODES } from '../lib/subprocess.mjs';
import { writeFilesManifest, removeFilesManifest } from '../lib/symbol-index/files-manifest.mjs';
import { getActiveSnapshot } from '../learning-store.mjs';

// Resolve sibling pipeline scripts (extract/summarise/embed) relative to THIS
// file, not the cwd. The cwd-relative form ('scripts/symbol-index/extract.mjs')
// only exists in the source repo; in a consumer the tooling lives under
// scripts/.claude-skills/symbol-index/, so a cwd-relative spawn was a silent
// MODULE_NOT_FOUND there. refresh-subprocess.mjs and its pipeline scripts are
// always siblings, so import.meta.dirname is correct in both layouts.
const sibling = (name) => path.join(import.meta.dirname, name);

/**
 * Spawn options for the extract subprocess (docs/plans/extract-idle-timeout.md).
 *
 * The extract child streams a `progress` record per file, so a healthy run is
 * never silent for long; the coverage-sized threshold is used as an **idle**
 * (inactivity) bound, NOT a total-duration one, so a slow-but-progressing
 * extraction is never truncated. Pulled out as a pure builder so a test can pin
 * `coverageConfig.hardTimeoutMs → idleTimeoutMs` and fail loudly if a future
 * edit reverts to a total `timeoutMs` (which silently re-opens the truncation
 * defect). Deliberately emits `idleTimeoutMs` and NO `timeoutMs`: an absolute
 * ceiling is a deferred, non-required guard (plan §6) — the child's output is
 * finite, so a "streams forever" runaway cannot occur.
 *
 * @param {{hardTimeoutMs: number}} coverageConfig
 * @returns {{stage: 'extract', idleTimeoutMs: number}}
 */
/** Heap bound (MB) for the extract child: dep-cruiser holds the whole import graph in one process, so a large repo exhausted node's default. */
export function extractHeapMb(env = process.env) {
  const raw = env.ARCH_EXTRACT_HEAP_MB;
  if (raw === undefined || raw === '') {
    // No extract-specific setting: an operator's own NODE_OPTIONS heap is honoured (a command-line flag would override it and could
    // LOWER a limit that was already sufficient), and only an unconfigured environment gets the default.
    return /--max[-_]old[-_]space[-_]size(=|\s+)\d+/.test(env.NODE_OPTIONS ?? '') ? null : 4096;
  }
  if (!/^\d+$/.test(String(raw).trim()) || Number(raw) < 512) {
    throw new Error(`ARCH_EXTRACT_HEAP_MB must be a whole number of megabytes, at least 512 (got ${JSON.stringify(raw)}); unset it to use the default`);
  }
  return Number(raw);
}

/** The operator-facing explanation when the extract child died of heap exhaustion (exit 134 / SIGABRT), else null. */
export function describeExtractHeapExit(err, heapMb = null) {
  const c = err?.cause;
  if (c?.exitCode === 134 || c?.signal === 'SIGABRT') {
    return `extract was aborted (exit 134/SIGABRT), most often by heap exhaustion${heapMb === null ? '' : ` at the ${heapMb} MB limit`}; if so, set ARCH_EXTRACT_HEAP_MB higher and re-run`;
  }
  return null;
}

export function buildExtractSpawnOpts(coverageConfig) {
  return { stage: 'extract', idleTimeoutMs: coverageConfig.hardTimeoutMs };
}

/**
 * Describe an idle-timeout stall from the latest `progress` record only
 * (docs/plans/refactor-symbol-index.md D3). A record carrying `file` means
 * that admitted file's parse is in flight; a bare record means path
 * admission/classification is in flight for a file the sensitive-path gate
 * has not yet cleared, so its name is deliberately withheld — naming the
 * previously-admitted file instead would be a confidently WRONG culprit.
 * `Object.hasOwn`, not truthiness: the discriminator is the field's
 * presence, so an empty or falsy path can never be silently reclassified as
 * an admission-stage stall. Pure + exported for direct unit testing without
 * provoking a real timeout.
 *
 * @param {Array<object>} records
 * @returns {string}
 */
export function describeExtractStall(records) {
  const progress = (records ?? []).filter(r => r?.type === 'progress');
  const last = progress[progress.length - 1];
  if (!last) return 'no progress records — wedged before the first file';
  return Object.hasOwn(last, 'file')
    ? `last file: ${last.file}`
    : 'wedged during path admission (filename withheld — not yet cleared by the sensitive-path gate)';
}

/**
 * Pure gate for the 8b timed-out-full recovery path — returns the exact
 * boolean the 8b `if` condition currently tests, synchronous, no I/O.
 * `runExtractSummariseEmbed` calls this FIRST and only calls
 * `getActiveSnapshot(repoId)` when it returns `true`, matching the source's
 * current behavior of never issuing that DB read otherwise.
 *
 * @param {{mode: string, extractionTimedOut: boolean}} args
 * @returns {boolean}
 */
export function shouldAttemptTimeoutRecovery({ mode, extractionTimedOut }) {
  return mode === 'full' && extractionTimedOut;
}

/**
 * Pure decision for the 8b recovery shape, given the `getActiveSnapshot`
 * result and the reached symbols — reproduces the 8b branch verbatim. No
 * I/O — the DB read already happened in the caller; this function only makes
 * the decision from its RESULT.
 *
 * @param {{priorForRecovery: {refreshId?: string}|null, finalSymbols: Array<{filePath: string}>, reachedFiles?: string[]}} args
 * @returns {{timeoutRecovery: {prior: object}|null, recoveredTouchedSet: Set<string>|null}}
 */
export function buildTimeoutRecovery({ priorForRecovery, finalSymbols, reachedFiles = [] }) {
  if (!priorForRecovery?.refreshId) {
    return { timeoutRecovery: null, recoveredTouchedSet: null };
  }
  // The touched-set is what extraction REACHED, not what produced symbols.
  // `finalSymbols` is the embed stage's output, so a file that was admitted,
  // parsed and classified to ZERO symbols (an empty file, one of only type
  // declarations) never appears in it — and copy-forward would then resurrect
  // that file's stale prior-refresh rows even though this run processed it
  // correctly. `reachedFiles` comes from extract.mjs's `processed` records,
  // which are emitted only on the success path.
  //
  // The union keeps `finalSymbols` as a floor: an older extract child that
  // predates the `processed` record emits none, so `reachedFiles` is empty and
  // this degrades to exactly today's behaviour rather than to "nothing was
  // reached" — the fail-open direction. Path identity is like-for-like: both
  // sides are the repo-relative POSIX path the extractor uses for
  // `symbol.filePath`. See docs/plans/silent-success-cluster.md KD-3.
  const touched = new Set(finalSymbols.map(s => s.filePath));
  for (const f of reachedFiles) if (typeof f === 'string' && f) touched.add(f);
  return {
    timeoutRecovery: { prior: priorForRecovery },
    recoveredTouchedSet: touched,
  };
}

/**
 * Write the `--files-from` manifest for a resolved `restrictFiles` scope, or
 * return `null` when there is no restriction at all. Factored out so the
 * fixes below are directly unit-testable without spawning the real
 * extract/summarise/embed subprocess chain.
 *
 * c191e74d781b/395e92881aa4: the record framing is NUL-delimited and owned by
 * `files-manifest.mjs`, shared with `extract.mjs`'s reader and the
 * duplication-detector's producer — the retired newline+`.trim()` format was
 * the one lossy hop in a chain that is NUL-clean from `git diff -z` onward,
 * and a mangled path here is a file silently left unindexed. Do not
 * hand-format this content; the three call sites must not drift.
 *
 * b021576b: `restrictFiles === null` means "no restriction, full walk";
 * `restrictFiles === []` means "a valid incremental scope of ZERO files"
 * (e.g. a diff touching only docs/config, nothing indexable changed) —
 * these are opposite intents. The old `restrictFiles.length > 0` check
 * conflated them, silently falling back to a full repo walk whenever the
 * incremental scope was legitimately empty. `!== null` is the correct
 * test: write the manifest (even empty) for ANY resolved array, so
 * extract.mjs (enumerateFiles/isFullRunFromFiles — same fix applied
 * there) sees the real zero-file scope instead of guessing "unrestricted"
 * — the caller below always runs the real pipeline rather than
 * short-circuiting on an empty scope, so a docs-only incremental refresh
 * still gets a genuine (zero-symbol) coverage measurement instead of no
 * measurement at all.
 *
 * e86a9cbb: the prior PID+timestamp path was predictable, and a plain 'w'
 * write follows a pre-existing symlink — a local attacker able to pre-stage
 * one at the guessable path could redirect this write. `flag: 'wx'`
 * (`O_CREAT|O_EXCL`) closed the PRE-creation half of that.
 *
 * It did not close the POST-creation half (M3, audit-code-manifest round 1):
 * `wx` refuses to open an existing path, but says nothing about the window
 * between this write closing and the extract subprocess opening the same
 * pathname in the shared temp root.
 *
 * `fs.mkdtempSync` — the class-1 form this repo's own `lib/temp-paths.mjs`
 * already prescribes for a disposable, private-to-one-run artifact — narrows
 * that window. `removeFilesManifest` tears the directory down.
 *
 * **Trust boundary, stated precisely** (R3 H1 → adjudicated `compromise`,
 * severity LOW). What this closes:
 *   - cross-UID access: the directory is `0700`, so no OTHER user can read,
 *     substitute, or symlink the manifest;
 *   - name predictability: `mkdtemp` mints an unguessable name per call, so
 *     nothing can be pre-staged at a derivable path (the old
 *     `arch-refresh-files-<pid>-<ts>-<rand>.txt` in the world-writable temp
 *     root could be, given the right clock and PID).
 *
 * What it does NOT close, deliberately: a process running as the SAME UID can
 * still enter the directory and substitute the manifest in that window. No
 * pathname scheme can prevent that, and defending it here would be incoherent
 * — such a process can equally rewrite `extract.mjs` (the reader), rewrite
 * `files-manifest.mjs` (the parser both transports share), modify the working
 * tree about to be indexed, or simply read `.env` for the API keys and DSN,
 * which are worth more than perturbing one refresh's file scope. A same-UID
 * attacker owns the toolchain; a lock on this one door buys nothing.
 *
 * A `--files-from-stdin` transport WAS considered and rejected on those
 * grounds: it removes this race but adds a second IPC mode and bidirectional
 * stream lifecycle (partial writes, EPIPE, drain-order deadlock) to a shared
 * subprocess helper that today owns stdio purely for JSONL results. Revisit
 * only if this boundary later crosses trust domains, or the toolchain becomes
 * immutable relative to the invoking user.
 *
 * @param {string[]|null} restrictFiles
 * @returns {string|null} the manifest's absolute path, or null if no
 *   restriction was passed at all
 */
export function writeFilesManifestIfRestricted(restrictFiles) {
  if (restrictFiles === null) return null;
  return writeFilesManifest(restrictFiles, 'arch-refresh-files-');
}

// Re-exported so this module's callers and tests keep one import site for the
// write/remove pair. The implementation lives in files-manifest.mjs, which owns
// the whole transport — see its docblock for the trust boundary.
export { removeFilesManifest };

/**
 * What the embed step's log line names: the model the vectors are actually made
 * with. Under Azure that is the profile's deployment, never the Gemini default
 * `concreteEmbedModel` still carries (a consumer's log read
 * `model=gemini-embedding-001` on a run that embedded with an Azure deployment).
 *
 * @param {{kind: string, requestModel: string}|undefined} embedProfile resolveEmbedProfile()
 * @param {string} concreteEmbedModel
 * @returns {string}
 */
export function embedLogLabel(embedProfile, concreteEmbedModel) {
  if (!embedProfile) return `model=${concreteEmbedModel}`;
  return `model=${embedProfile.requestModel}, ${embedProfile.kind}`;
}

/**
 * Run the extract → summarise → embed subprocess pipeline (steps 6-8 + 8b).
 *
 * @param {{repoRoot: string, repoId: string, mode: string, restrictFiles: string[]|null, includeDelegates: boolean, coverageConfig: object, concreteEmbedModel: string, embedProfile?: {kind: string, requestModel: string}, logOk: (s: string) => void}} args
 * @returns {Promise<{finalSymbols: Array<object>, violations: Array<object>, importEdges: Array<object>, coverageLine: object|null, extractionTimedOut: boolean, timeoutRecovery: object|null, recoveredTouchedSet: Set<string>|null}>}
 */
export async function runExtractSummariseEmbed({ repoRoot, repoId, mode, restrictFiles, includeDelegates, coverageConfig, concreteEmbedModel, embedProfile, logOk }) {
  // 6. Run extract → summarise → embed pipeline
  const heapMb = extractHeapMb();
  const extractArgs = [...(heapMb === null ? [] : [`--max-old-space-size=${heapMb}`]), sibling('extract.mjs'), '--root', repoRoot, '--mode', mode];
  // Hand the touched-file list to extract via a temp manifest (--files-from)
  // rather than a `--files <comma-joined>` argv. A large incremental
  // changeset (1600+ files on Windows) overflows the OS command-line limit
  // → `spawn ENAMETOOLONG`. The manifest is NUL-framed (lossless for any
  // filename — files-manifest.mjs) and removed in the finally below.
  const filesManifest = writeFilesManifestIfRestricted(restrictFiles);
  if (filesManifest) {
    extractArgs.push('--files-from', filesManifest);
  }
  if (includeDelegates) {
    extractArgs.push('--include-delegates');
    logOk('WARNING: --include-delegates is a debug/visibility flag. Index will include thin-facade duplicates; do NOT publish this snapshot as a normal baseline. Re-run without the flag for standard operations.');
  }
  logOk(`extracting symbols...`);
  let extracted;
  // The bound is an IDLE (inactivity) timeout, not a total-duration one
  // (docs/plans/extract-idle-timeout.md): the child streams a `progress`
  // record per file, so a healthy-but-slow extraction keeps the timer reset
  // and is never truncated — only genuine silence (a wedged parse) trips it.
  // A trip here is a DEGRADED MEASUREMENT, not a failed refresh: the symbol
  // index is independently valuable (#16), so we synthesise the coverage
  // record and recover the un-reached tail via copy-forward. Any OTHER
  // abnormal death keeps today's failure behaviour. The parent owns the
  // timer (§2.1.8) precisely because it is immune to the child's synchronous
  // blocking — a parent-side idle timer observes silence correctly even
  // while the child is wedged in synchronous work.
  let extractionTimedOut = false;
  try {
    extracted = await runJsonLinesAsyncStrict('node', extractArgs, buildExtractSpawnOpts(coverageConfig));
  } catch (err) {
    if (err.code === SUBPROC_ERROR_CODES.KILLED_BY_SIGNAL && err.cause?.timedOut) {
      extractionTimedOut = true;
      extracted = err.cause.records || [];
      // The record count is deliberately surfaced here (final-gate shadow
      // finding 0a6e553b): D3's withheld-admission case names no file, so
      // this count plus the formatSkipLog aggregate are what actually bound
      // the operator's search when the name is withheld.
      logOk(`WARNING: extract went idle for ${coverageConfig.hardTimeoutMs}ms `
        + `(no output — a wedged parse, not a slow one; ${(err.cause?.records ?? []).length} progress record(s) seen; ${describeExtractStall(err.cause?.records)}) — `
        + `coverage will report extraction_timeout; reached symbols publish and the un-reached tail recovers via copy-forward`);
    } else {
      const heap = describeExtractHeapExit(err, heapMb);
      if (heap) { logOk(`ERROR: ${heap}`); err.message = `${err.message} (${heap})`; }
      throw err;
    }
  } finally {
    // Removes the manifest AND its private directory — see removeFilesManifest.
    removeFilesManifest(filesManifest);
  }
  const symbolsRaw = extracted.filter(r => r.type === 'symbol');
  const violations = extracted.filter(r => r.type === 'violation');
  // Files extraction actually REACHED (admitted → parsed → classified). Emitted
  // only on extract.mjs's success path, so a parse failure is excluded — unlike
  // the  tick, which fires before the parse. Empty when paired with an
  // extract child predating the record; buildTimeoutRecovery degrades to
  // finalSymbols in that case. See docs/plans/silent-success-cluster.md KD-3.
  const reachedFiles = extracted.filter(r => r.type === 'processed').map(r => r.file);
  const importEdges = extracted.filter(r => r.type === 'import');
  const coverageLine = extracted.find(r => r.type === 'coverage') || null;
  logOk(`extracted ${symbolsRaw.length} symbols, ${violations.length} violations, ${importEdges.length} internal import edges`);

  // 7. Summarise (only non-redacted)
  logOk(`summarising...`);
  const summarised = await runJsonLinesAsyncStrict('node', [sibling('summarise.mjs')], {
    input: symbolsRaw.map(r => JSON.stringify(r)).join('\n') + '\n',
    stage: 'summarise',
  });
  const summarisedSymbols = summarised.filter(r => r.type === 'symbol');

  // 8. Embed
  logOk(`embedding (${embedLogLabel(embedProfile, concreteEmbedModel)})...`);
  const embedded = await runJsonLinesAsyncStrict('node', [sibling('embed.mjs')], {
    input: summarisedSymbols.map(r => JSON.stringify(r)).join('\n') + '\n',
    env: { ARCH_INDEX_EMBED_CONCRETE: concreteEmbedModel },
    stage: 'embed',
  });
  const finalSymbols = embedded.filter(r => r.type === 'symbol');

  // 8b. Timed-out-full recovery. A full extraction is a synchronous ts-morph
  // loop; the hard timeout is a parent-owned SIGKILL, so a slow run under
  // load is killed MID-LOOP and the tail of files is never reached — their
  // symbols (and their duplicate_justification flags) vanish from a snapshot
  // that still publishes as `full`. Field-observed on a consumer: a full
  // refresh dropped 146 symbols including a file whose 3 pragmas then
  // mis-reported as `unresolved`. There is no jsx-extraction gap — the file
  // parses fine; it was simply never reached.
  //
  // A truncated full run is really a partial run, so recover it exactly as
  // an incremental does: treat the files we DID reach as the "touched" set.
  // Coverage still records `unverified (extraction_timeout)` — recovery
  // restores completeness, it does not launder the degraded verdict.
  let timeoutRecovery = null;
  let recoveredTouchedSet = null;
  if (shouldAttemptTimeoutRecovery({ mode, extractionTimedOut })) {
    const priorForRecovery = await getActiveSnapshot(repoId);
    ({ timeoutRecovery, recoveredTouchedSet } = buildTimeoutRecovery({ priorForRecovery, finalSymbols, reachedFiles }));
    if (timeoutRecovery) {
      logOk(`WARNING: full extraction was truncated by timeout — reached ${recoveredTouchedSet.size} file(s); `
        + `recovering the rest via copy-forward from ${priorForRecovery.refreshId} `
        + `(snapshot stays coverage-unverified). Re-run \`npm run arch:refresh:full\` unloaded for a clean baseline.`);
    } else {
      logOk('WARNING: full extraction truncated by timeout and no prior snapshot to recover from — publishing a partial full snapshot.');
    }
  }

  return { finalSymbols, violations, importEdges, coverageLine, extractionTimedOut, timeoutRecovery, recoveredTouchedSet };
}
