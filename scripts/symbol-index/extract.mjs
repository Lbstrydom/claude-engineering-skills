#!/usr/bin/env node
/**
 * @fileoverview Phase B.1 — symbol extractor.
 *
 * Uses **ts-morph** for intra-file symbol extraction (functions, classes,
 * components, hooks) per spike S1; **dependency-cruiser** for the file-to-file
 * import graph + layering rules.
 *
 * Routes every candidate through `sensitive-egress-gate.mjs` BEFORE capturing
 * body text. Sensitive-by-path files are skipped; non-allowlisted-extension
 * files emit no symbol records.
 *
 * Emits:
 *   - One `{type: "symbol", ...}` JSON line per extracted symbol on stdout
 *   - One `{type: "violation", ...}` JSON line per dep-cruiser layering violation
 *   - One `{type: "summary", counts: {...}}` line at end
 *
 * @module scripts/symbol-index/extract
 */
import path from 'node:path';
import fs from 'node:fs';
import { Project, ts } from 'ts-morph';
import { signatureHash } from '../lib/symbol-index.mjs';
import {
  // gateSymbolForEgress no longer needed at call sites — file-level
  // enforcement is hoisted via resolveAndClassify (Gemini-G2 WS-CANON
  // fix). The gate remains the single seam other callers can use.
  isPythonIndexPath,
  containsSecrets,
  redactSecrets,
  SECRET_REDACTED,
} from '../lib/sensitive-egress-gate.mjs';
import { formatSkipLog } from '../lib/sensitive-paths.mjs';
import { isThinDelegate } from '../lib/symbol-index/thin-delegate.mjs';
import { runPythonStage } from '../lib/symbol-index/python-extract.mjs';
import { eligibleFiles } from '../lib/symbol-index/graph-coverage.mjs';
import { parseArgs, KNOWN_FLAGS } from '../lib/symbol-index/extract-args.mjs';
import { admitFile, loadAndParseFile, MAX_FILE_BYTES } from '../lib/symbol-index/file-admission.mjs';
import {
  enumerateFiles, enumerateFilesWithOwnership, coverageUniverse, isFullRunFromFiles,
} from '../lib/symbol-index/file-enumeration.mjs';
import { extractGraphAndViolations, isInternalEdge, INDEXABLE_EXTENSIONS } from '../lib/symbol-index/import-graph.mjs';
import { emitProgress } from '../lib/symbol-index/extract-progress.mjs';
import { emit } from '../lib/cli-io.mjs';
import { isInvokedAsScript } from '../lib/cli-entry.mjs';

export { KNOWN_FLAGS, isInternalEdge, enumerateFiles, enumerateFilesWithOwnership, coverageUniverse, isFullRunFromFiles };

/**
 * Declaration extraction: functions, classes, and function-valued variable
 * declarations. Pure — no redaction, no emission, no stats.
 *
 * @param {import('ts-morph').SourceFile} sourceFile
 * @returns {Array<{symbolName: string, kind: string, startLine: number, endLine: number, signature: string, bodyText: string, isExported: boolean}>}
 */
function classifySymbolsInFile(sourceFile) {
  const candidates = [];

  for (const fn of sourceFile.getFunctions()) {
    candidates.push({
      symbolName: fn.getName() || '(anonymous)',
      kind: 'function',
      startLine: fn.getStartLineNumber(),
      endLine: fn.getEndLineNumber(),
      signature: `function ${fn.getName() || ''}(${fn.getParameters().map(p => p.getText()).join(',')})`,
      bodyText: fn.getBodyText() || '',
      isExported: fn.isExported(),
    });
  }
  for (const cls of sourceFile.getClasses()) {
    candidates.push({
      symbolName: cls.getName() || '(anonymous)',
      kind: 'class',
      startLine: cls.getStartLineNumber(),
      endLine: cls.getEndLineNumber(),
      signature: `class ${cls.getName() || ''}`,
      bodyText: cls.getText() || '',
      isExported: cls.isExported(),
    });
  }
  for (const v of sourceFile.getVariableDeclarations()) {
    const init = v.getInitializer();
    if (!init) continue;
    const initKind = init.getKindName();
    if (initKind === 'ArrowFunction' || initKind === 'FunctionExpression') {
      candidates.push({
        symbolName: v.getName(),
        kind: 'function',
        startLine: v.getStartLineNumber(),
        endLine: v.getEndLineNumber(),
        signature: `const ${v.getName()} = ${initKind}`,
        bodyText: v.getText() || '',
        isExported: v.isExported() || v.getVariableStatement()?.isExported() || false,
      });
    }
  }

  return candidates;
}

/**
 * Thin-delegate filter + secret redaction + emission — runs strictly after
 * `admitFile`'s decision (a file only reaches here once admission, load, and
 * classification have all already happened), mutating the shared `stats`
 * counters for skippedDelegate/redacted/symbolCount.
 *
 * @param {ReturnType<typeof classifySymbolsInFile>} candidates
 * @param {{rel: string, includeDelegates: boolean, stats: object}} ctx
 */
function redactAndEmit(candidates, { rel, includeDelegates, stats }) {
  for (const c of candidates) {
    // Thin-delegate filter: skip 1-line facades like
    //   const addListener = (...args) => target.method(...args);
    // before they enter the cluster index. See isThinDelegate().
    // --include-delegates flag disables the filter for operators who want
    // the full per-module view in arch:render.
    if (!includeDelegates && isThinDelegate(c.bodyText)) {
      stats.skippedDelegate++;
      continue;
    }
    // WS-CANON (Gemini-G2 fix): path-level enforcement (sensitive,
    // extension, symlink-escape) is done ONCE per file in admitFile — we
    // know this file already passed. This loop only needs the body-secret
    // check to decide whether to redact this specific candidate's body
    // before egress.
    const willRedact = containsSecrets(c.bodyText);
    if (willRedact) stats.redacted++;

    // R1 H3: signature can carry default-arg literals that contain secrets
    // (e.g. `function f(key="AKIA...")`). When the body fired the secret
    // gate, redact the signature too so no field leaks to summarise/embed.
    // Also defensive-check signature even when body looked clean — a parser
    // edge case could put the secret only in the signature.
    const safeSignature = (willRedact || containsSecrets(c.signature))
      ? redactSecrets(c.signature)
      : c.signature;

    const record = {
      type: 'symbol',
      filePath: rel,
      symbolName: c.symbolName,
      kind: c.kind,
      startLine: c.startLine,
      endLine: c.endLine,
      signature: safeSignature,
      bodyText: willRedact ? '' : c.bodyText,
      signatureHash: signatureHash({
        symbolName: c.symbolName,
        // hash always uses the ORIGINAL signature/body so cache identity
        // tracks the real artifact, not the redacted display copy
        signature: c.signature,
        bodyText: c.bodyText,
      }),
      isExported: c.isExported,
      purposeSummary: willRedact ? SECRET_REDACTED : null,
      embedding: null,
      redacted: willRedact,
    };
    emit(record);
    stats.symbolCount++;
  }
}

/**
 * Walk the repo (or a subset of files) and emit symbol records. Sequences
 * the four per-file steps: admitFile -> loadAndParseFile ->
 * classifySymbolsInFile -> redactAndEmit.
 *
 * @param {string[]} filePaths - absolute paths
 * @param {string} repoRoot - absolute path
 * @param {{includeDelegates?: boolean}} [opts] - opts.includeDelegates skips the thin-delegate filter (debug/visibility)
 * @returns {{symbolCount: number, skippedPath: number, skippedExt: number, skippedSize: number, skippedDelegate: number, redacted: number, statFailures: number, parseFailures: number}}
 */
export function extractSymbols(filePaths, repoRoot, opts = {}) {
  // statFailures/parseFailures (audit 9cc6f93b, 2026-07-17): both catches
  // below used to swallow the failure with no counter and no result-shape
  // signal — a run could report a clean summary while silently omitting
  // files. Additive only: does NOT change what's read, skipped, or how a
  // sensitive/symlink path is classified (INC-001) — counting only.
  const stats = { symbolCount: 0, skippedPath: 0, skippedExt: 0, skippedSize: 0, skippedDelegate: 0, redacted: 0, statFailures: 0, parseFailures: 0 };
  // Aggregate sensitive-path skips and emit ONE redacted log block at end
  // (plan: docs/plans/sustainability-cleanup-batch.md WS3, Gemini-r2-G3).
  const skippedSensitive = [];
  // skipAddingFilesFromTsConfig + skipFileDependencyResolution prevent ts-morph
  // from auto-loading imported modules (vendored types, monorepo siblings, etc.)
  // which is what ballooned the wine-cellar refresh to 4.3GB heap.
  const project = new Project({
    useInMemoryFileSystem: false,
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    compilerOptions: {
      allowJs: true,
      checkJs: false,
      // Named constants, not magic numbers (symbol-index-pipeline-reliability-
      // hardening Theme 3, R3): verified against the installed ts-morph's
      // re-exported `ts` at implementation time — target/module/moduleResolution
      // resolve to 99/99/100, the exact values these constants replace.
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });

  for (const abs of filePaths) {
    const rel = path.relative(repoRoot, abs).replace(/\\/g, '/');
    // Liveness heartbeat (docs/plans/extract-idle-timeout.md). This
    // synchronous loop is bounded by the parent's IDLE timeout, which resets on
    // any stdout record. A file yields no `symbol` records if it is skipped or
    // contains no extractable declarations, so symbol output alone is NOT a
    // reliable liveness signal — emit a `progress` beat at the TOP of every
    // iteration, BEFORE admission is even decided, so the max silent interval
    // is exactly one file's processing time regardless of outcome. Goes to
    // stdout via `emit` (NOT `emitProgress`, which is stderr and invisible to
    // the parent's timer). refresh.mjs's record filters ignore the `progress`
    // type, so the published snapshot is unchanged.
    // Position is UNCHANGED — before any filesystem work — so the maximum
    // silent interval is <= what it was before this change, for every file.
    // The path is NOT attached here: nothing has classified it yet, and a
    // full (unrestricted) walk enumerates `.env`/`secrets/**` like any
    // other file. The name is attached only after admitFile clears it
    // (docs/plans/refactor-symbol-index.md D1 — INC-001 fail-closed).
    emit({ type: 'progress' });

    const admission = admitFile(abs, { repoRoot });
    if (!admission.admitted) {
      switch (admission.reason) {
        case 'lexical-skip':
          stats.skippedPath++;
          skippedSensitive.push({ path: rel, category: admission.lexicalSkip.category, pattern: admission.lexicalSkip.pattern, action: 'dropped' });
          break;
        case 'resolution-failed':
          stats.skippedPath++;
          skippedSensitive.push({ path: rel, category: 'sensitive', pattern: null, action: 'skip-resolution-failed' });
          break;
        case 'escaped-repo':
          stats.skippedPath++;
          skippedSensitive.push({ path: rel, category: 'sensitive', pattern: null, action: 'skip-symlink-escape' });
          break;
        case 'sensitive':
          stats.skippedPath++;
          skippedSensitive.push({
            path: rel, category: 'sensitive', pattern: null,
            action: admission.cls.lexical === 'sensitive' ? 'dropped' : 'skip-canonical-sensitive',
          });
          break;
        case 'extension-not-allowlisted':
          stats.skippedExt++;
          break;
        case 'stat-error':
          stats.statFailures++;
          emitProgress(`stat-error: ${rel} — ${admission.error.message}`);
          break;
        case 'size-cap':
          stats.skippedSize++;
          emitProgress(`skip-size: ${rel} (${Math.round(admission.size / 1024)}KB > ${MAX_FILE_BYTES / 1024}KB)`);
          break;
      }
      continue;
    }

    // Named beat: admitFile is the single point that has cleared this path
    // against the sensitive-path policy (lexical + canonical + escape +
    // extension + size). Fail-closed BY CONSTRUCTION — the name is
    // attached iff admitted, so a rejection reason added later is silent
    // by default (INC-001: never allow what you could not classify).
    // Also the parse-start marker the parent's wedge diagnostic reads (D3),
    // and the pre-parse liveness tick for EVERY admitted file (D2) — this
    // supersedes the old size-gated large-file tick, which fired only for
    // files over MAX_FILE_BYTES/2.
    emit({ type: 'progress', file: rel });
    // Python goes to its own parser stage (python-extract.mjs), never ts-morph.
    if (isPythonIndexPath(admission.canonicalPath)) {
      // No collector means nobody will parse it: count it, never drop it silently.
      if (opts.pythonAdmissions) opts.pythonAdmissions.push(admission); else { stats.parseFailures++; emitProgress(`parse-error: ${rel} — no Python stage attached`); }
      continue;
    }

    const parsed = loadAndParseFile(admission, project, { repoRoot, readHooks: opts.readHooks });
    if (!parsed.ok) {
      stats.parseFailures++;
      const detail = parsed.reason === 'parse-error' ? parsed.error.message : parsed.detail;
      emitProgress(`parse-error: ${rel} — ${detail}`);
      continue;
    }

    const candidates = classifySymbolsInFile(parsed.sourceFile);
    redactAndEmit(candidates, { rel, includeDelegates: opts.includeDelegates, stats });

    // The SUCCESS marker — "admitted, parsed, and classified". Distinct from the
    // `progress` tick at the top of this loop, which is a parse-START liveness
    // signal: it fires BEFORE loadAndParseFile, so a parse failure `continue`s
    // having already emitted it. Consumers that need "files actually reached"
    // must read this, not that — deriving a touched-set from the start marker
    // marks parse-failed files as reached and suppresses their correct
    // copy-forward. Carrying `rel` is safe for the same reason the start
    // marker's is: both are downstream of admitFile (INC-001 fail-closed).
    // See docs/plans/silent-success-cluster.md KD-3.
    emit({ type: 'processed', file: rel });

    // Release SourceFile after we're done with it so the project doesn't
    // accumulate 800+ in-memory ASTs (memory growth was a contributor to
    // the 4.3GB heap in wine-cellar's hung run).
    try { project.removeSourceFile(parsed.sourceFile); } catch { /* ignore */ }
  }

  for (const line of formatSkipLog(skippedSensitive, { logger: 'extract' })) {
    process.stderr.write(`  ${line}\n`);
  }

  return stats;
}

async function main() {
  const args = parseArgs(process.argv);
  const repoRoot = path.resolve(args.root);
  const extractionWalk = enumerateFilesWithOwnership(repoRoot, args.files);
  const files = extractionWalk.files;
  if (extractionWalk.disowned != null && extractionWalk.disowned.size > 0) {
    emitProgress(`ownership: ${extractionWalk.disowned.size} of ${extractionWalk.walked} walked `
      + `file(s) are gitignored-and-untracked — excluded from the index, the coverage `
      + `denominator and the import graph.`);
  } else if (extractionWalk.degraded) {
    // Fail-open, but never silently: the corpus below is UNVERIFIED, not
    // confirmed to be the repo's own code.
    emitProgress('WARNING: could not classify path ownership via git — indexing every walked '
      + 'file, including any vendored or gitignored tree. Symbol counts and the duplication '
      + 'score below are unverified.');
  }
  if (args.includeDelegates) {
    emitProgress('WARNING: --include-delegates is a debug/visibility flag. The resulting index includes thin-facade duplicates and should not be used as a baseline snapshot — re-run without the flag for normal operations.');
  }
  emitProgress(`scanning ${files.length} files (mode=${args.mode})`);
  const pythonAdmissions = [];
  const stats = extractSymbols(files, repoRoot, { includeDelegates: args.includeDelegates, pythonAdmissions });
  // ── Coverage denominator: its OWN whole-repo walk, not `files` ────────────
  //
  // `files` answers "which files am I re-extracting symbols for" — restricted
  // on an incremental run. Coverage asks a DIFFERENT question: "of the repo's
  // eligible files, how many did the cruiser reach". One variable was serving
  // both, and that conflation is why coverage was suppressed on every
  // incremental run and the gate read `unknown` for 13 days straight
  // (measured 2026-08-09: last real measurement 2026-07-27).
  //
  // The suppression was the RIGHT call for the code as it stood — measuring a
  // whole-repo numerator against a changed-files denominator would have
  // produced a real-looking ratio from the wrong universe. But the numerator
  // was never the problem: `extractGraphAndViolations` cruises `targets` (the
  // source dirs) on EVERY run, incremental included. Only the denominator was
  // missing, so the fix is to compute it independently rather than to
  // withhold the measurement.
  //
  // Cost: one unrestricted walk + a statSync per file, against a
  // dependency-cruise of the same tree that has already run. The walk is the
  // cheap half of a measurement that was being thrown away.
  const universeWalk = args.materialised ? extractionWalk : coverageUniverse(repoRoot, args.files, extractionWalk, (root, restrict) => enumerateFilesWithOwnership(root, restrict));
  // The ownership verdict on the wire (stderr prose is parsed by nobody): a parent resting a judgement on this run must tell "verified" from "git could not be asked" (wine #1336).
  const degradedWarning = [extractionWalk, universeWalk].find((w) => w.degraded)?.warning;
  if (degradedWarning) emit({ type: 'ownership', degraded: true, warning: degradedWarning });
  const universeFiles = universeWalk.files;
  // §2.1.1's third clause: a file this pipeline refuses to read must not count
  // against the denominator. An unreadable file is excluded for the same
  // reason — it is not a coverage failure, and failing closed here would
  // understate coverage on precisely the repos with generated monsters.
  //
  // A file whose size cannot be read is excluded too — but note the direction:
  // excluding SHRINKS the denominator and RAISES the reported ratio. That is
  // the optimistic direction, so it must never be silent (final-gate M6). It
  // is counted and warned about; a repo where this fires often is a repo whose
  // coverage number deserves suspicion.
  let statFailures = 0;
  const isTooLarge = (abs) => {
    try {
      return fs.statSync(abs).size > MAX_FILE_BYTES;
    } catch {
      statFailures++;
      return true;
    }
  };
  // Always measurable now: the denominator is the repo's eligible universe on
  // both run modes, so the ratio is commensurable with the whole-repo cruise
  // regardless of how many files were re-extracted.
  const python = await runPythonStage({
    repoRoot, symbolAdmissions: pythonAdmissions, universeFiles, admit: admitFile, redactAndEmit, emit,
    log: emitProgress, stats, includeDelegates: args.includeDelegates, disowned: universeWalk.disowned, maxBytes: MAX_FILE_BYTES,
  });
  // A .py the gate refuses (sensitive, symlink-escaped, oversize) is never read, so it is neither in the
  // denominator nor NAMED in the uncruised samples — the same clause as the size cap (§2.1.1).
  const isExcluded = (abs) => isTooLarge(abs) || (isPythonIndexPath(abs) && !admitFile(abs, { repoRoot }).admitted);
  const eligible = eligibleFiles(universeFiles, { repoRoot, isTooLarge: isExcluded, extensions: INDEXABLE_EXTENSIONS });
  if (statFailures > 0) {
    emitProgress(`WARNING: ${statFailures} file(s) excluded from the coverage `
      + `denominator because their size could not be read — the reported ratio `
      + `is optimistic by that much.`);
  }
  const graphStats = await extractGraphAndViolations(repoRoot, {
    eligible, disowned: universeWalk.disowned, python, ownedFiles: universeFiles, ownershipDegraded: universeWalk.degraded,
  });
  // `coverage` travels on its own `{type:'coverage'}` line, not inside
  // `counts` — that field is a flat scalar bag and consumers treat it as one.
  const { coverage: _coverage, ...graphCounts } = graphStats;
  emit({ type: 'summary', counts: { ...stats, ...graphCounts } });
  emitProgress(`done — symbols=${stats.symbolCount} violations=${graphStats.violationCount} skipped-path=${stats.skippedPath} skipped-ext=${stats.skippedExt} skipped-size=${stats.skippedSize} skipped-delegate=${stats.skippedDelegate} redacted=${stats.redacted} stat-failures=${stats.statFailures} parse-failures=${stats.parseFailures}`);
}

// Test seam (symbol-index-pipeline-reliability-hardening Theme 3) — mirrors
// the `_internals` pattern already used by drift.mjs / anthropic-client.mjs /
// file-io.mjs / shared.mjs. `admitFile`'s four `classify`-stubbable reason
// values (resolution-failed, escaped-repo, sensitive, extension-not-
// allowlisted) are independently testable via `classify` injection with no
// real filesystem symlink fixture; `MAX_FILE_BYTES` lets a size-cap test
// assert the boundary without hand-computing the constant twice.
export const _internals = {
  admitFile, loadAndParseFile, classifySymbolsInFile, redactAndEmit, MAX_FILE_BYTES, parseArgs,
};

// CLI-only entry guard (2026-07-18). `main()` used to run unconditionally at
// module scope, so ANY `import` of this file kicked off a full symbol
// extraction — minutes of work, plus JSON-lines spraying onto the importer's
// stdout. That made the module effectively un-importable, which is very likely
// why `enumerateFiles` had no export and no direct test despite being a pure,
// obviously-testable walker. Found while writing
// `scripts/spikes/observed-graph-discovery-spike.mjs`, which needs the real
// enumerator. Same idiom as gemini-review.mjs / cache-hitrate-check.mjs;
// `node scripts/symbol-index/extract.mjs ...` behaves exactly as before.
if (isInvokedAsScript(import.meta.url)) {
  main().catch(err => {
    process.stderr.write(`extract: fatal: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}
