/**
 * @fileoverview The file-coverage ledger — every changed file ends an audit with exactly
 * one recorded outcome, and an outcome that means "not examined" is never reported as
 * "examined and clean".
 *
 * ## The defect this closes (storyline field report, 2026-09-30)
 *
 * A 68-file diff held 12 `.cs` files. Two audit rounds and the final review returned
 * APPROVE; not one C# file had been read, and nothing in any output said so. The tool had
 * no concept of per-file coverage: each stage decided silently whether to look at a file,
 * and "did not look" and "looked and found nothing" printed identically.
 *
 * ## Shape of the contract (docs/plans/file-coverage-contract-and-csharp.md §2)
 *
 * `buildCoverageReport` is PURE. Its inputs are measurements taken elsewhere — the VCS
 * change record, admission decisions, per-pass render stats, tool and wave results — and
 * its output is one versioned, strict `_coverage` object:
 *
 *   - `files[]`   the canonical ledger, one record per changed path (uncapped)
 *   - `counts`    RECOMPUTED from `files[]`, never accumulated separately
 *   - `status`    complete | partial | none | incomplete   (derived)
 *   - `gate`      pass | warn | fail                        (derived)
 *
 * Classification (`class`: what kind of file) and outcome (`outcome`: what happened to it)
 * are separate fields, because a profiled file can still be unreadable.
 *
 * ## Read evidence is render evidence, not examination
 *
 * `read.*` says how much of a file a COMPLETED pass was handed. A pass that failed or timed
 * out contributes nothing: rendering a file into a request that never produced a result
 * examined nothing.
 *
 * ## The invariant validator
 *
 * A violated invariant (duplicate identity, an impossible class/outcome pair, `audited`
 * with nothing read, a count that does not match the ledger) sets `status: 'incomplete'`
 * and lists the reason. The builder NEVER emits optimistic totals over a ledger it cannot
 * vouch for.
 *
 * @module scripts/lib/audit/file-coverage
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { normalizePath } from '../file-io.mjs';
import { prefixRange, unreadChangedLines } from '../hunk-window.mjs';
import { buildHunkMap } from './hunk-evidence.mjs';

export { buildHunkMap };
import { classifyFileCoverage } from '../language-profiles.mjs';
import { classifyPath } from '../sensitive-paths.mjs';
import { summariseRequiredSubjects } from './required-subjects.mjs';
import { formatCoverageSuffix, shortCoverageFiles } from '../coverage-format.mjs';
import { toolRunConfig } from '../tool-run-config.mjs';
import { TOOL_STATE_PRECEDENCE, TOOL_STATES, worstToolState } from '../tool-states.mjs';

export const COVERAGE_SCHEMA_VERSION = 1;

export const COVERAGE_CLASSES = Object.freeze(['profiled', 'model-only', 'declarative', 'non-code', 'uncovered']);
export const COVERAGE_OUTCOMES = Object.freeze([
  'audited', 'not-admitted', 'excluded-infra', 'excluded-user', 'sensitive', 'deleted', 'unreadable', 'budget-omitted',
]);
/**
 * `windowed` = a partial render centred on the diff hunks (hunk-window.mjs); `head-cut` = a partial render of the file's
 * start. Both are partial: a file in either state is wholly examined only when `changedLinesUnread === 0`.
 */
export const READ_STATES = Object.freeze(['full', 'windowed', 'head-cut', 'none', 'unknown']);
export const CHANGE_KINDS = Object.freeze(['added', 'modified', 'deleted', 'renamed', 'untracked']);
export const COVERAGE_STATUSES = Object.freeze(['complete', 'partial', 'none', 'incomplete']);
/**
 * What universe the ledger describes (docs/plans/prepush-convergence-cluster-a.md). Derived, never an input: `code` = at least one
 * reviewable changed file (or one excluded by policy); `no-code-in-scope` = files changed, none reviewable (70b5); `no-change-set` =
 * nothing changed to cover, which is what plan/full scope always looks like (5c16). The last two are not measurements of code, so
 * they never carry `gate: 'pass'`.
 */
export const SCOPE_OUTCOMES = Object.freeze(['code', 'no-code-in-scope', 'no-change-set']);
export const COVERAGE_GATES = Object.freeze(['pass', 'warn', 'fail']);

/** Capability states (chunking etc). `degraded` = the analysis bailed out and a coarser fallback was used. */
export const CAP_STATES = Object.freeze(['completed', 'unsupported', 'not_run', 'failed', 'degraded']);

// The tool-state vocabulary lives in shared-lib (tool-states.mjs): the runner speaks it too and must not import this layer.
export { TOOL_STATE_PRECEDENCE, TOOL_STATES, worstToolState };

/** Cross-wave projection of a wave's own richer state (kept in `reason`). */
export const WAVE_STATES = Object.freeze(['completed', 'ineligible', 'partial', 'errored', 'unavailable', 'unmeasured']);

const PathSchema = z.string().min(1);
const enumOf = (values) => z.enum([...values]);

const PassReadSchema = z.object({
  charsRendered: z.number().int().nonnegative(),
  headCut: z.boolean(),
  passCompleted: z.boolean(),
}).strict();

export const FileRecordSchema = z.object({
  path: PathSchema,
  class: enumOf(COVERAGE_CLASSES),
  language: z.string().nullable(),
  outcome: enumOf(COVERAGE_OUTCOMES),
  reason: z.string().nullable(),
  changeKind: enumOf(CHANGE_KINDS),
  renamedFrom: z.string().nullable(),
  read: z.object({
    state: enumOf(READ_STATES),
    charsOnDisk: z.number().int().nonnegative().nullable(),
    bestCharsRendered: z.number().int().nonnegative().nullable(),
    byPass: z.record(z.string(), PassReadSchema),
  }).strict(),
  changedLinesUnread: z.number().int().nonnegative().nullable(),
  analysis: z.object({
    chunking: enumOf(CAP_STATES).nullable(),
    tools: z.array(z.object({ id: z.string(), status: enumOf(TOOL_STATES) }).strict()),
  }).strict(),
  // Present ONLY on a record the operator declared with --require (an absent key = byte-identical to a run without it).
  // `requiredContext`: the file is not in the change set: a subject to be read, not a change to be reviewed.
  required: z.boolean().optional(),
  requiredContext: z.boolean().optional(),
}).strict();

const RequiredSubjectSchema = z.object({
  path: z.string(), status: z.enum(['FULL', 'PARTIAL', 'UNREAD', 'SENSITIVE', 'N/A']), reason: z.string().nullable(),
}).strict();

const ToolProjectSchema = z.object({
  path: z.string().nullable(),
  kind: z.string().nullable(),
  status: enumOf(TOOL_STATES),
  reason: z.string().nullable(),
}).strict();

export const CoverageSchema = z.object({
  schemaVersion: z.literal(COVERAGE_SCHEMA_VERSION),
  status: enumOf(COVERAGE_STATUSES),
  gate: enumOf(COVERAGE_GATES),
  // Optional ON READ: a ledger serialized before this field existed stays valid. validateCoverage re-derives it when present.
  scopeOutcome: enumOf(SCOPE_OUTCOMES).optional(),
  changedTotal: z.number().int().nonnegative(),
  counts: z.object({
    byClass: z.record(z.string(), z.number().int().nonnegative()),
    byOutcome: z.record(z.string(), z.number().int().nonnegative()),
    required: z.number().int().nonnegative(),
    examined: z.number().int().nonnegative(),
    short: z.number().int().nonnegative(),
    excludedRequired: z.number().int().nonnegative(),
  }).strict(),
  uncoveredByExtension: z.record(z.string(), z.number().int().nonnegative()),
  files: z.array(FileRecordSchema),
  tools: z.array(z.object({
    id: z.string(),
    profile: z.string().nullable(),
    status: enumOf(TOOL_STATES),
    projects: z.array(ToolProjectSchema),
    filesCovered: z.number().int().nonnegative(),
  }).strict()),
  toolPolicy: z.object({
    disabled: z.boolean(),
    restore: z.boolean().nullable(),
    deadlineMs: z.number().int().nonnegative().nullable(),
    maxProjects: z.number().int().nonnegative().nullable(),
  }).strict(),
  waves: z.array(z.object({
    id: z.string(),
    state: enumOf(WAVE_STATES),
    eligible: z.number().int().nonnegative().nullable(),
    changed: z.number().int().nonnegative().nullable(),
    reason: z.string().nullable(),
  }).strict()),
  invariantViolations: z.array(z.string()),
  // Only when --require was given (docs/plans/copilot-feedback-item4.md Cluster A).
  requiredSubjects: z.object({
    declared: z.number().int().nonnegative(),
    full: z.number().int().nonnegative(),
    notApplicable: z.number().int().nonnegative(),
    notFull: z.array(RequiredSubjectSchema),
    subjects: z.array(RequiredSubjectSchema),
  }).strict().optional(),
}).strict();

// ── The recorder: what the passes measure while they run ────────────────────

/**
 * Accumulates per-pass render stats and per-file chunking states DURING an audit. The passes
 * call `recordRead` at every reader call site and `markPass` when the pass ends; the builder
 * reads the result. A pass that never calls `markPass(name, true)` is NOT completed, so a
 * crashed pass cannot vouch for anything it rendered.
 *
 * @returns {{recordRead: Function, markPass: Function, recordChunking: Function,
 *   passes: Map<string, {completed: boolean, stats: object[]}>, chunking: Map<string, string>}}
 */
export function createCoverageRecorder() {
  const passes = new Map();
  const chunking = new Map();
  const entry = (name) => {
    if (!passes.has(name)) passes.set(name, { completed: false, stats: [] });
    return passes.get(name);
  };
  return {
    passes,
    chunking,
    /** @param {string} pass @param {object|null} stats readFilesAs*Detailed().stats */
    recordRead(pass, stats) { if (stats) entry(pass).stats.push(stats); },
    /** @param {string} pass @param {boolean} completed */
    markPass(pass, completed) { entry(pass).completed = !!completed; },
    /** @param {string} filePath @param {string} state one of CAP_STATES */
    recordChunking(filePath, state) { chunking.set(normalizePath(filePath), state); },
  };
}

/**
 * The measured reader a pass calls instead of `readFilesAs*Context`: byte-identical output (the string readers wrap the same
 * code), plus the render stats recorded under the pass's name. `getDiffMap` is read at call time (the diff is parsed after this
 * is created); `annotated` selects the diff-annotated reader.
 *
 * @param {{recordRead: Function}} recorder
 * @param {() => Map|null} getDiffMap
 * @param {{plain: Function, annotated: Function}} readers the two *Detailed readers, injected to keep this module import-light
 * @returns {(pass: string, files: string[], opts: object, annotated?: boolean) => string}
 */
export function makeRenderFor(recorder, getDiffMap, { plain, annotated }, getHunkMap = null) {
  return (pass, files, opts, useAnnotated = false) => {
    const hunkMap = getHunkMap ? getHunkMap() : null;
    // The annotated reader is handed the SAME hunks the ledger measures against (D7) — verified, with the
    // wholly-changed fallback — in the diffMap shape it reads. No hunk map → the caller's diffMap, as before.
    // No diff evidence at all (an explicit file list, no change record): an over-budget file grows whole into the
    // pass's leftover budget instead of staying head-cut; with diff evidence its hunk window already grows.
    const { context, stats } = useAnnotated
      ? annotated(files, hunkMap ? hunkMap.asDiffMap() : getDiffMap(), opts)
      : plain(files, hunkMap?.applicable ? { ...opts, hunksFor: hunkMap.hunksFor } : { ...opts, growUnknownWhole: true });
    recorder.recordRead(pass, stats);
    return context;
  };
}

/** The changed-file list the ledger is built over: the VCS record, else the explicit list. One rule for both readers of it. */
function changedListOf({ coverageChanged, changedFiles = [], fileFilter }) {
  return coverageChanged ?? (changedFiles.length > 0 ? changedFiles : (fileFilter ?? []));
}

/**
 * The round's hunk map: `buildHunkMap` over the ledger's changed list. The ONE selection rule the legacy readers, the
 * ledger and the tiered discovery read share (docs/plans/final-review-hunk-windows.md D3).
 */
export function buildRoundHunkMap({ diffMap = null, coverageChanged = null, changedFiles = [], fileFilter = null } = {}) {
  return buildHunkMap({ diffMap, changed: changedListOf({ coverageChanged, changedFiles, fileFilter }), coverageChanged });
}

/**
 * Start measuring an audit: the recorder, the measured reader, and the chunking observer wired together. One call so the
 * orchestrator (over the size limit) carries one line, not three.
 *
 * `coverageChanged` / `changedFiles` / `fileFilter` select the hunk map (`buildHunkMap`); it is built on the
 * first read, because `diffMap` is parsed after this runs.
 *
 * @returns {{recorder: object, renderFor: Function, getHunkMap: () => object}}
 */
export function startCoverage({ getDiffMap, plain, annotated, setChunkingObserver, coverageChanged = null, changedFiles = [], fileFilter = null }) {
  const recorder = createCoverageRecorder();
  setChunkingObserver((filePath, state) => recorder.recordChunking(filePath, state));
  let hunkMap = null;
  const getHunkMap = () => (hunkMap ??= buildRoundHunkMap({ diffMap: getDiffMap(), coverageChanged, changedFiles, fileFilter }));
  recorder.getHunkMap = getHunkMap;
  return { recorder, renderFor: makeRenderFor(recorder, getDiffMap, { plain, annotated }, getHunkMap), getHunkMap };
}

/** The ledger's inputs as `finding-assembly` takes them (`data.coverageInput`). `changed`: VCS record, else the explicit list. */
export function makeCoverageInput({ recorder, coverageChanged, changedFiles, fileFilter, coverageExcluded, diffMap, toolCapability, noTools, requiredSubjects = null }) {
  // The SAME map the readers rendered against when the recorder carries one (D7); built fresh otherwise.
  const hunkMap = recorder?.getHunkMap?.() ?? buildRoundHunkMap({ diffMap, coverageChanged, changedFiles, fileFilter });
  return {
    recorder,
    changed: changedListOf({ coverageChanged, changedFiles, fileFilter }),
    excludedInfra: coverageExcluded?.infra ?? [],
    excludedUser: coverageExcluded?.user ?? [],
    required: requiredSubjects ?? [],
    hunks: hunkMap.applicable ? hunkMap.hunksFor : null,
    hunksExpected: hunkMap.applicable,
    tools: toolCapability.coverageTools ?? [],
    // the policy the tools ran under, recorded beside their results (`_coverage.toolPolicy`)
    toolPolicy: { disabled: !!noTools, restore: toolRunConfig.restore, deadlineMs: toolRunConfig.deadlineMs, maxProjects: 6 },
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function ext(filePath) {
  const base = String(filePath).replace(/\\/g, '/').split('/').pop();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '(no extension)';
}

/**
 * Best render evidence for one path across all recorded passes.
 * Only COMPLETED passes count toward `state`, `bestCharsRendered` and the rendered line ranges; every pass that
 * requested the path is kept in `byPass` as evidence. `renderedRanges` is the UNION over completed passes (a reader
 * that reports `ranges`); `prefixChars` holds the head-cut lengths of renders that report none (older producers),
 * resolved to line ranges once the file's text is read.
 */
function readEvidence(key, passes) {
  const byPass = {};
  let charsOnDisk = null;
  let bestFull = false;
  let bestChars = null;
  let requestedByAny = false;
  let unreadableIn = false;
  let budgetOmittedIn = false;
  let anyStats = false;
  let windowedAny = false;
  const renderedRanges = [];
  const prefixChars = [];
  for (const [name, p] of passes) {
    for (const st of p.stats) {
      anyStats = true;
      const inFull = (st.full || []).some((f) => normalizePath(f) === key);
      const cut = (st.headTruncated || []).find((h) => normalizePath(h.path) === key);
      const inUnreadable = (st.unreadable || []).some((f) => normalizePath(f) === key);
      const inBudget = (st.budgetOmitted || []).some((f) => normalizePath(f) === key);
      if (inUnreadable) { unreadableIn = true; requestedByAny = true; }
      if (inBudget) { budgetOmittedIn = true; requestedByAny = true; }
      if (!inFull && !cut) continue;
      requestedByAny = true;
      if (cut && (charsOnDisk === null || cut.charsOnDisk > charsOnDisk)) charsOnDisk = cut.charsOnDisk;
      // One entry per pass, best render wins: a full render supersedes a head-cut one within the same pass.
      const prev = byPass[name];
      byPass[name] = {
        charsRendered: Math.max(prev?.charsRendered ?? 0, cut ? cut.charsRendered : 0),
        headCut: (prev ? prev.headCut : true) && !!cut,
        passCompleted: p.completed,
      };
      if (p.completed) {
        if (inFull) bestFull = true;
        if (cut) {
          bestChars = Math.max(bestChars ?? 0, cut.charsRendered);
          if (cut.windowed) windowedAny = true;
          if (Array.isArray(cut.ranges)) renderedRanges.push(...cut.ranges);
          else prefixChars.push(cut.charsRendered);
        }
      }
    }
  }
  // A full render's `charsRendered` is the file's size when we know it, else 0 (the reader reports full files by path only).
  for (const v of Object.values(byPass)) if (!v.headCut) v.charsRendered = charsOnDisk ?? 0;
  let state;
  if (!anyStats) state = 'unknown';
  else if (bestFull) state = 'full';
  else if (bestChars !== null) state = windowedAny ? 'windowed' : 'head-cut';
  else state = 'none';
  return {
    state, charsOnDisk, bestCharsRendered: bestFull ? (charsOnDisk ?? null) : bestChars,
    byPass, requestedByAny, unreadableIn, budgetOmittedIn, renderedRanges, prefixChars,
  };
}

/**
 * Changed lines no completed pass rendered (upstream 58f4e3a5): the file's changed ranges minus the UNION of every
 * completed pass's rendered ranges — two passes that each read a different part of a file add up. `null` when it
 * cannot be measured (no hunk evidence, or the file cannot be read).
 */
function measureUnread(path, fileHunks, changeKind, ev, readText) {
  const wholeFileNew = changeKind === 'added' || changeKind === 'untracked';
  if (!Array.isArray(fileHunks) && !wholeFileNew) return null;
  const text = readText(path);
  if (typeof text !== 'string') return null;
  const lineCount = text.split('\n').length;
  const hunks = Array.isArray(fileHunks) ? fileHunks : [{ startLine: 1, lineCount }];
  const covered = [...ev.renderedRanges, ...ev.prefixChars.map((c) => prefixRange(text, c))];
  return unreadChangedLines({ lineCount, hunks, ranges: covered }).unread;
}

// ── The builder ─────────────────────────────────────────────────────────────

/**
 * @param {object} input
 * @param {Array<string|{path: string, changeKind?: string, renamedFrom?: string|null}>} input.changed
 *   the VCS change record (git --name-status -z), in order
 * @param {Iterable<string>} [input.excludedInfra] paths refused as audit infrastructure
 * @param {Iterable<string>} [input.excludedUser] paths excluded by --exclude-paths / .auditignore
 * @param {{passes: Map, chunking: Map}|null} [input.recorder] measured render evidence
 * @param {Array<object>} [input.tools] `{id, profile, status, projects:[{path,kind,status,reason,files}], filesCovered}`
 * @param {Array<object>} [input.waves] `{id, state, eligible, changed, reason}`
 * @param {object|null} [input.toolPolicy]
 * @param {Map<string, Array<{startLine:number, lineCount:number}>>|null} [input.hunks] new-side hunks by path
 * @param {(p: string) => boolean} [input.existsOnDisk]
 * @param {(p: string) => string|null} [input.readText] for measuring unread changed lines
 * @param {Array<{path: string, sensitive?: boolean}>} [input.required] the operator's --require subjects: joined to the universe
 *   even when unchanged, admitted whatever their class, and summarised as `requiredSubjects`. A `sensitive` one is never admitted
 * @param {boolean} [input.hunksExpected] the round declared a diff (buildHunkMap evidence `expected`): an unmeasurable partial read is then an invariant violation
 * @returns {object} a CoverageSchema-valid `_coverage`
 */
export function buildCoverageReport(input) {
  const {
    changed = [], excludedInfra = [], excludedUser = [], recorder = null, tools = [], waves = [],
    toolPolicy = null, hunks = null, hunksExpected = false, required: declaredRequired = [],
    existsOnDisk = (p) => fs.existsSync(p),
    readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } },
  } = input || {};

  const infra = new Set([...excludedInfra].map((p) => normalizePath(p)));
  const user = new Set([...excludedUser].map((p) => normalizePath(p)));
  const passes = recorder?.passes ?? new Map();
  const chunking = recorder?.chunking ?? new Map();
  const violations = [];

  // Normalised identity → first record wins; a duplicate input is reported, not silently merged.
  const seen = new Map();
  for (const raw of changed) {
    const rec = typeof raw === 'string' ? { path: raw } : raw;
    if (!rec || typeof rec.path !== 'string' || rec.path === '') continue;
    const key = normalizePath(rec.path);
    if (seen.has(key)) { violations.push(`duplicate changed path (identity ${key})`); continue; }
    seen.set(key, rec);
  }
  // A required subject is part of the universe whether or not the diff touches it (an unchanged lockfile the operator wants
  // read). One absent from the change record is a context subject: nothing to review, something to read.
  const reqByKey = new Map();
  for (const r of declaredRequired) {
    if (!r || typeof r.path !== 'string' || r.path === '') continue;
    const key = normalizePath(r.path);
    reqByKey.set(key, r);
    if (!seen.has(key)) seen.set(key, { path: r.path, changeKind: 'modified', requiredContext: true });
  }

  const files = [];
  for (const [key, rec] of seen) {
    const cls = classifyFileCoverage(rec.path);
    const changeKind = CHANGE_KINDS.includes(rec.changeKind) ? rec.changeKind : 'modified';
    const ev = readEvidence(key, passes);
    const req = reqByKey.get(key);
    let outcome;
    let reason = null;
    if (changeKind === 'deleted') outcome = 'deleted';
    else if (infra.has(key)) outcome = 'excluded-infra';
    else if (user.has(key)) outcome = 'excluded-user';
    else if (req?.sensitive || classifyPath(rec.path) === 'sensitive') outcome = 'sensitive';
    // The operator's declaration admits a required non-code file (the mirror of .auditignore as the opt-out).
    else if ((cls.class === 'non-code' || cls.class === 'uncovered') && !req) outcome = 'not-admitted';
    else if (!existsOnDisk(rec.path)) { outcome = 'unreadable'; reason = 'not on disk'; }
    else if (ev.state === 'full' || ev.state === 'windowed' || ev.state === 'head-cut') outcome = 'audited';
    // No render evidence at all is NOT "audited": nothing here can vouch that a pass ever saw the file.
    else if (ev.state === 'unknown') { outcome = 'unreadable'; reason = 'no render evidence recorded'; }
    else if (ev.unreadableIn) { outcome = 'unreadable'; reason = 'the reader could not read it'; }
    else if (ev.budgetOmittedIn) { outcome = 'budget-omitted'; reason = 'context budget spent before it was rendered'; }
    else { outcome = 'unreadable'; reason = ev.requestedByAny ? 'no completed pass rendered it' : 'no pass requested it'; }

    // Changed lines no completed pass rendered — null unless we can actually measure it.
    let changedLinesUnread = null;
    // `hunks` is the audit's hunk map lookup (buildHunkMap) or, from older callers, a Map keyed by normalised path.
    const hunksOf = () => (typeof hunks === 'function' ? hunks(rec.path) : (hunks?.get?.(key) ?? hunks?.get?.(rec.path) ?? null));
    if (outcome === 'audited' && ev.state === 'full') changedLinesUnread = 0;
    else if (outcome === 'audited' && (ev.state === 'head-cut' || ev.state === 'windowed')) {
      changedLinesUnread = measureUnread(rec.path, hunksOf(), changeKind, ev, readText);
      // Diff evidence was expected, the file was read only in part, and its change still could not be measured (it
      // became unreadable mid-audit): the ledger cannot vouch for it, so it says so — never an unknown that converges.
      if (changedLinesUnread === null && hunksExpected) violations.push(`${rec.path}: changed lines could not be measured although diff evidence was expected`);
    } else if (outcome === 'budget-omitted') {
      // A pass asked for it and the context budget ran out first: every changed line went unread, which is at least as
      // bad as a partial read and must block convergence the same way (final gate G1, round 2). `unreadable` stays
      // null — it is its own short outcome (missing, refused, never requested), not a budget shortfall a re-run fixes.
      changedLinesUnread = measureUnread(rec.path, hunksOf(), changeKind, { renderedRanges: [], prefixChars: [] }, readText);
    }

    const fileTools = [];
    for (const t of tools) {
      for (const proj of t.projects || []) {
        if ((proj.files || []).some((f) => normalizePath(f) === key)) fileTools.push({ id: t.id, status: proj.status });
      }
    }

    files.push({
      ...(req ? { required: true, ...(rec.requiredContext ? { requiredContext: true } : {}) } : {}),
      path: rec.path.replace(/\\/g, '/'),
      class: cls.class,
      language: cls.language,
      outcome,
      reason,
      changeKind,
      renamedFrom: rec.renamedFrom ?? null,
      read: {
        state: ev.state,
        charsOnDisk: ev.charsOnDisk,
        bestCharsRendered: ev.bestCharsRendered,
        byPass: ev.byPass,
      },
      changedLinesUnread,
      analysis: { chunking: chunking.get(key) ?? null, tools: fileTools },
    });
  }

  // ── denominator matrix (plan §2) ────────────────────────────────────────
  const byClass = Object.fromEntries(COVERAGE_CLASSES.map((c) => [c, 0]));
  const byOutcome = Object.fromEntries(COVERAGE_OUTCOMES.map((o) => [o, 0]));
  const uncoveredByExtension = {};
  let required = 0;
  let examined = 0;
  let auditedRequired = 0;
  let presentRequired = 0;
  let excludedRequired = 0;
  const reviewable = new Set(['profiled', 'model-only', 'declarative']);

  for (const f of files) {
    byClass[f.class]++;
    byOutcome[f.outcome]++;
    if (f.class === 'uncovered') { const e = ext(f.path); uncoveredByExtension[e] = (uncoveredByExtension[e] || 0) + 1; }

    // impossible cells
    const excluded = f.outcome === 'excluded-infra' || f.outcome === 'excluded-user';
    if (f.outcome === 'audited' && f.read.state === 'none') violations.push(`${f.path}: audited with nothing read`);
    if ((f.class === 'non-code' || f.class === 'uncovered') && f.outcome === 'audited' && !f.required) violations.push(`${f.path}: ${f.class} file recorded as audited`);
    if (reviewable.has(f.class) && f.outcome === 'not-admitted') violations.push(`${f.path}: ${f.class} file recorded as not-admitted`);
    if (f.class === 'uncovered' && !['not-admitted', 'deleted', 'sensitive'].includes(f.outcome) && !excluded && !f.required) violations.push(`${f.path}: uncovered file with outcome ${f.outcome}`);

    // A context subject is read, not reviewed: it has no change to cover, so it stays out of the changed-source denominators.
    if (f.requiredContext) continue;
    if (reviewable.has(f.class)) {
      if (excluded) { excludedRequired++; continue; }
      if (f.outcome === 'sensitive') { required++; presentRequired++; continue; }
      required++;
      if (f.outcome !== 'deleted') presentRequired++;
      if (f.outcome === 'audited') auditedRequired++;
      const wholly = f.outcome === 'audited'
        && (f.read.state === 'full' || ((f.read.state === 'head-cut' || f.read.state === 'windowed') && f.changedLinesUnread === 0));
      if (wholly) examined++;
    } else if (f.class === 'uncovered' && f.outcome === 'not-admitted') {
      required++;
      presentRequired++;
    }
  }
  const short = required - examined;

  // ── derivations ─────────────────────────────────────────────────────────
  let status;
  if (violations.length > 0) status = 'incomplete';
  // `none` = the change was not MEASURED at all: no present required file was audited. A file that was audited
  // but read partially is `partial` (short, visible in the suffix), not `none` — failing a round because a large file
  // exceeds the per-file read window would make every repo with a big file unable to converge. Convergence is a
  // separate decision: a MEASURED changed-line shortfall withholds it (convergence.mjs), which became actionable once
  // windows grow into the pass budget (hunk-window.mjs) — a re-run on the short files can now read them.
  else if (presentRequired > 0 && auditedRequired === 0) status = 'none';
  else if (short > 0) status = 'partial';
  else status = 'complete';
  const scopeOutcome = deriveScopeOutcome({ required, excludedRequired, changedTotal: files.length });
  let gate;
  if (status === 'none' || status === 'incomplete') gate = 'fail';
  else if (status === 'partial' || excludedRequired > 0 || scopeOutcome !== 'code') gate = 'warn';
  else gate = 'pass';

  const report = {
    schemaVersion: COVERAGE_SCHEMA_VERSION,
    status,
    gate,
    scopeOutcome,
    changedTotal: files.length,
    counts: { byClass, byOutcome, required, examined, short, excludedRequired },
    uncoveredByExtension,
    files,
    tools: tools.map((t) => ({
      id: t.id,
      profile: t.profile ?? null,
      status: t.status ?? worstToolState((t.projects || []).map((p) => p.status)),
      projects: (t.projects || []).map((p) => ({ path: p.path ?? null, kind: p.kind ?? null, status: p.status, reason: p.reason ?? null })),
      filesCovered: t.filesCovered ?? 0,
    })),
    toolPolicy: {
      disabled: !!toolPolicy?.disabled,
      restore: toolPolicy?.restore ?? null,
      deadlineMs: toolPolicy?.deadlineMs ?? null,
      maxProjects: toolPolicy?.maxProjects ?? null,
    },
    waves: waves.map((w) => ({
      id: w.id, state: w.state, eligible: w.eligible ?? null, changed: w.changed ?? null, reason: w.reason ?? null,
    })),
    invariantViolations: violations,
    ...(reqByKey.size > 0 ? { requiredSubjects: summariseRequiredSubjects(files) } : {}),
  };
  return report;
}

/** The one derivation of `scopeOutcome` - the builder writes it and `validateCoverage` re-derives it, so they cannot drift. */
function deriveScopeOutcome({ required, excludedRequired, changedTotal }) {
  if (required > 0 || excludedRequired > 0) return 'code';
  return changedTotal === 0 ? 'no-change-set' : 'no-code-in-scope';
}

/**
 * Validate a `_coverage` value against the strict schema AND re-derive its counts from `files[]`.
 * Returns `{ok:true}` or `{ok:false, problems}` — used by consumers (audit-loop, the transcript
 * projection, tests) that must not trust a ledger they did not build.
 */
export function validateCoverage(cov) {
  const parsed = CoverageSchema.safeParse(cov);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const problems = [];
  const c = parsed.data;
  if (c.changedTotal !== c.files.length) problems.push(`changedTotal ${c.changedTotal} != files.length ${c.files.length}`);
  if (c.scopeOutcome !== undefined) {
    const want = deriveScopeOutcome({ required: c.counts.required, excludedRequired: c.counts.excludedRequired, changedTotal: c.files.length });
    if (c.scopeOutcome !== want) problems.push(`scopeOutcome ${c.scopeOutcome} != derived ${want}`);
  }
  const ids = new Set();
  for (const f of c.files) {
    const k = normalizePath(f.path);
    if (ids.has(k)) problems.push(`duplicate identity ${k}`);
    ids.add(k);
  }
  const recount = {};
  for (const f of c.files) recount[f.outcome] = (recount[f.outcome] || 0) + 1;
  for (const [o, n] of Object.entries(c.counts.byOutcome)) {
    if ((recount[o] || 0) !== n) problems.push(`counts.byOutcome.${o} ${n} != recount ${recount[o] || 0}`);
  }
  return problems.length ? { ok: false, problems } : { ok: true };
}

// ── The VCS change record ───────────────────────────────────────────────────

const STATUS_KIND = { A: 'added', M: 'modified', D: 'deleted', T: 'modified', U: 'modified' };

/**
 * Parse `git diff --name-status -z` output into change records. NUL-delimited, so a path with spaces, quotes or
 * a newline survives (a newline-split parse of `--name-only` does not). A rename or copy (`R100` / `C075`) carries
 * TWO paths — old then new; the record is the NEW path with `renamedFrom` set, because that is the file present
 * in the working tree. Change kind comes from git, never from filesystem presence.
 *
 * @param {string} output raw stdout
 * @throws {Error} on a truncated or structurally invalid stream — a caller must not read a short list as a complete one
 * @returns {Array<{path: string, changeKind: string, renamedFrom: string|null}>}
 */
export function parseNameStatusZ(output) {
  const text = String(output || '');
  if (text === '') return [];
  // Every field is NUL-TERMINATED: a stream that does not end in NUL was cut off mid-record.
  if (!text.endsWith('\0')) throw new Error('name-status output is not NUL-terminated (truncated)');
  const tokens = text.slice(0, -1).split('\0');
  const records = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i];
    const code = status[0];
    if (!status || !/^[A-Z]/.test(status)) throw new Error('name-status record has no status code');
    const arity = code === 'R' || code === 'C' ? 3 : 2;
    if (i + arity > tokens.length) throw new Error(`name-status record "${status}" is missing path field(s)`);
    const paths = tokens.slice(i + 1, i + arity);
    if (paths.some((p) => !p)) throw new Error(`name-status record "${status}" has an empty path`);
    if (arity === 3) records.push({ path: paths[1], changeKind: code === 'R' ? 'renamed' : 'added', renamedFrom: paths[0] });
    else records.push({ path: paths[0], changeKind: STATUS_KIND[code] || 'modified', renamedFrom: null });
    i += arity;
  }
  return records;
}

// ── Presentation ────────────────────────────────────────────────────────────
// The wording lives in coverage-format.mjs (dependency-free, so the pure final-review envelope can import it);
// re-exported here so callers have one import for the ledger.
export { formatCoverageSuffix, shortCoverageFiles };


/**
 * The reviewer-facing projection of `_coverage` (audit-plan R2-H1): counts, status and gate are the
 * canonical ones, computed before projection; only `files[]` is cut, to every record that is short
 * of full coverage (capped), plus a digest of the FULL ledger so the projection is checkable.
 *
 * @param {object} cov a validated `_coverage`
 * @param {{maxShown?: number, digest?: (s: string) => string}} [opts]
 */
export function projectCoverageForReview(cov, { maxShown = 200, digest } = {}) {
  if (!cov || !Array.isArray(cov.files)) return cov;
  const hash = digest ?? ((text) => crypto.createHash('sha256').update(text).digest('hex'));
  const shortFiles = shortCoverageFiles(cov);
  const shown = shortFiles.slice(0, maxShown);
  return {
    ...cov,
    files: undefined,
    filesProjection: {
      projection: true,
      fullCount: cov.files.length,
      digest: hash(JSON.stringify(cov.files)),
      shortTotal: shortFiles.length,
      shown,
      shownTruncated: Math.max(0, shortFiles.length - shown.length),
    },
  };
}
