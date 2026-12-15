/**
 * @fileoverview Requirements extraction — read source files, ask an LLM for
 * de-facto requirement assertions, run N times and merge.
 * Plan: docs/plans/requirements-layer.md — Plan-Phase A.
 *
 * De-facto assertions are HYPOTHESES, not requirements, until human/test-
 * confirmed — the prompt frames them descriptively. IDs are content-seeded
 * (`REQ-<kind>-<hash8>`), never positional, never LLM-supplied.
 *
 * @module scripts/lib/requirements/extract
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isPathSensitive, redactSecrets } from '../sensitive-egress-gate.mjs';
import { jaccardSimilarity } from '../ledger.mjs';
import { callOpenAI } from '../brainstorm/openai-adapter.mjs';

/** The default provider call of this domain, for a caller outside it (the refresh) that wraps it with a spend limit. */
export const defaultModelCall = callOpenAI;
import { resolveModel } from '../model-resolver.mjs';
import { ASSERTION_MAX, REQUIREMENT_KINDS, RawExtractionItemSchema, withAssertion } from './schema.mjs';
import { parseLlmJson } from './llm-json.mjs';
import { estimateTokens } from '../repo-context.mjs';
import { contentHash } from './freshness.mjs';
import { addUsage, newUsage, newPairingStats, mergePairingStats, pairRequirements, defaultPairingCall } from './pairing.mjs';

const MERGE_THRESHOLD = 0.6;            // assertion jaccard sim to count as "same"
// `CHUNK_TOKEN_BUDGET` caps a batch's *input*; it is deliberately small
// because extraction *output* scales with batch size — an invariant-rich
// file yields ~15-20 requirement objects, and too large a batch overflows
// `EXTRACT_MAX_OUTPUT_TOKENS` (a length-truncated response is unusable).
const CHUNK_TOKEN_BUDGET = 18_000;
const EXTRACT_MAX_OUTPUT_TOKENS = 16_000;

export const EXTRACTION_PROMPT = `You are extracting DE-FACTO REQUIREMENTS from existing source code — the
behavioural / safety / security / correctness / persistence invariants the
code already enforces (things that must remain TRUE as the code evolves).
These are DESCRIPTIVE observations of what the code does — hypotheses, not
yet confirmed intent.

Rules — each requirement:
- ONE sentence, a CHECKABLE assertion an automated audit could verify
  true/false against a future diff.
- at most ${ASSERTION_MAX} characters: anything longer is CUT and can no longer be
  checked. Split a longer rule into two complete requirements.
- NOT mechanical/low-level ("imports zod"). NOT vague ("must be secure").
- kind: one of security | safety | correctness | behavioural | persistence.
- checkable: true if an automated audit could verify it.
- provenance: [{file, anchor}] — WHERE it is declared/evidenced.
- appliesTo: [file or glob] — the files the invariant GOVERNS (often wider
  than provenance; [] if unknown).
- evidence: { code: [file refs], tests: [test refs] }.

Output STRICT JSON ONLY:
{"requirements":[{"assertion":"...","kind":"...","checkable":true,
  "provenance":[{"file":"...","anchor":"..."}],"appliesTo":["..."],
  "evidence":{"code":["..."],"tests":["..."]}}]}`;

/** Normalised assertion text for stable content-hashing. */
function normalizeAssertion(a) {
  return String(a).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '').trim();
}

/** The words that flip or bound a rule: two assertions differing here are not one rule. */
function polarity(a) {
  return (normalizeAssertion(a).match(/\b(?:not|never|no|nor|without|cannot)\b|n't\b|\d+/g) || []).sort().join(' ');
}

/** Content-seeded id: REQ-<kind>-<hash8> over kind + assertion + provenance files. */
export function assignId(c) {
  const provFiles = (c.provenance || []).map((p) => p.file).sort().join('|');
  const h = crypto.createHash('sha256')
    .update(`${c.kind}\x00${normalizeAssertion(c.assertion)}\x00${provFiles}`)
    .digest('hex').slice(0, 8);
  return `REQ-${c.kind}-${h}`;
}

/**
 * Merge raw extraction items across runs. Two items are "the same" when
 * assertion jaccard ≥ MERGE_THRESHOLD AND `kind` matches. The label also varies
 * between runs, so a different kind still matches when all of these hold: the
 * cluster has nothing from this run (one run's two items are two rules), they
 * share a provenance file, and they agree on negations and numbers. The kind is
 * then the first in `REQUIREMENT_KINDS`, so run order cannot change it. The survivor's
 * `seenInRuns` counts distinct runs it appeared in (audit: spike found a
 * single run misses ~1 real invariant).
 *
 * With `samePairs` (`{a: [run, index], b: [run, index]}`, from `pairReads`) two paired items always share a
 * cluster, whatever their wording or kind; the kind is still the first in `REQUIREMENT_KINDS`. Such a cluster
 * keeps its longest text within the 200-character limit (first read on a tie). Call this ONCE
 * with every read and every pair, so run counts stay right for 3 or more reads. Without pairs nothing changes.
 *
 * `judged` lists `{run, file}` for each read the model compared in a file. An item of read r in file f is judged
 * when some read >= r was judged for f; its answer replaces word overlap, so only an identical text merges
 * unpaired, even within one read. A read that fell back is not listed and keeps word overlap.
 *
 * @param {Array<Array<object>>} runResults - one raw-item array per run
 * @param {number} totalRuns
 * @param {{samePairs?: {a: number[], b: number[]}[], judged?: {run: number, file: string}[]}} [opts]
 * @returns {object[]} merged `RequirementCandidate`-shaped objects
 */
export function mergeRequirements(runResults, totalRuns, { samePairs = [], judged = [] } = {}) {
  // Read r's pairing compared it with the EARLIER reads, so against a cluster holding one of those only its own answer
  // counts; inside a single read any answer from that read onwards does.
  const isJudged = (run, file, cl) => judged.some((j) => j.file === file
    && (j.run === run || (j.run > run && [...cl.runs].every((r) => r === run))));
  const clusters = []; // { rep, runs:Set, items:[], paired }
  const partners = new Map();
  for (const { a, b } of samePairs) {
    const [ka, kb] = [a.join(':'), b.join(':')];
    partners.set(ka, [...(partners.get(ka) || []), kb]);
    partners.set(kb, [...(partners.get(kb) || []), ka]);
  }
  const placed = new Map();
  runResults.forEach((items, runIdx) => {
    (items || []).forEach((it, itemIdx) => {
      if (!it || !it.assertion || !it.kind) return;
      const key = `${runIdx}:${itemIdx}`;
      const forced = (partners.get(key) || []).map((k) => placed.get(k)).find(Boolean);
      const overruled = (cl) => isJudged(runIdx, fileOf(it), cl)
        && normalizeAssertion(cl.rep.assertion) !== normalizeAssertion(it.assertion);
      const similar = forced ? [] : clusters.filter((cl) => !overruled(cl) &&
        jaccardSimilarity(normalizeAssertion(cl.rep.assertion), normalizeAssertion(it.assertion)) >= MERGE_THRESHOLD);
      const files = new Set((it.provenance || []).map((p) => p.file));
      let c = forced
        ?? similar.find((cl) => cl.items.some((i) => i.kind === it.kind))
        ?? similar.find((cl) => !cl.runs.has(runIdx)
          && polarity(cl.rep.assertion) === polarity(it.assertion)
          && cl.items.some((i) => (i.provenance || []).some((p) => files.has(p.file))));
      if (!c) { c = { rep: it, runs: new Set(), items: [] }; clusters.push(c); }
      if (partners.has(key)) c.paired = true;
      c.runs.add(runIdx);
      c.items.push(it);
      placed.set(key, c);
    });
  });
  return clusters.map((c) => {
    const uniq = (arr) => [...new Set(arr.filter(Boolean))];
    const texts = c.items.map((i) => i.assertion.trim());
    // A paired cluster keeps its longest text within the limit, so a detail only one read stated survives the merge.
    const fits = texts.filter((t) => t.length <= ASSERTION_MAX).sort((a, b) => b.length - a.length);
    const whole = c.paired ? (fits[0] ?? texts[0]) : c.rep.assertion.trim();
    const merged = {
      assertion: whole,
      kind: REQUIREMENT_KINDS.find((k) => c.items.some((i) => i.kind === k)) ?? c.rep.kind,
      checkable: c.items.some((i) => i.checkable === true),
      provenance: uniq(c.items.flatMap((i) => (i.provenance || []).map((p) => JSON.stringify({
        file: String(p.file || ''), anchor: String(p.anchor || '').slice(0, 200),
      })))).map((s) => JSON.parse(s)),
      appliesTo: uniq(c.items.flatMap((i) => i.appliesTo || [])),
      evidence: {
        code: uniq(c.items.flatMap((i) => i.evidence?.code || [])),
        tests: uniq(c.items.flatMap((i) => i.evidence?.tests || [])),
      },
      seenInRuns: c.runs.size,
      confidence: c.runs.size >= totalRuns ? 'high' : 'low',
    };
    if (merged.provenance.length === 0) merged.provenance = [{ file: c.rep.provenance?.[0]?.file || 'unknown', anchor: '' }];
    // Identity keeps its original 200-character basis, so clipping re-ids nothing.
    merged.id = assignId({ ...merged, assertion: whole.slice(0, 200) });
    return withAssertion(merged, whole);
  });
}

/**
 * Boundary detectors, coarsest-safe-first. Each is tried only after the finer
 * one above it has already failed to shrink a chunk below budget — the
 * escalation exists because a single TOP-LEVEL declaration can itself be
 * larger than the budget (measured: `legacy-production-audit.mjs`'s
 * `runLegacyProductionAudit` is ~1,600 lines, a single `export async function`
 * declaration, well over 18K tokens on its own — the file that motivated this
 * escalation in the first place, on the whole-repo run this was built for).
 *
 *  1. TOP-LEVEL — a line starting in column 0 with `export`, `function`,
 *     `const`, `class`, … A part is a set of whole declarations, because the
 *     extractor is reading for invariants and half a function has none.
 *  2. SECTION BANNER — `// ── … ──` at ANY indentation. These are seams a
 *     HUMAN already marked as invariant-bearing inside a large function; using
 *     them is not an arbitrary cut, it is reusing an existing decision.
 *  3. BLANK LINE — the coarsest fallback: split before any non-blank line
 *     immediately following a blank one. Used only when a declaration has
 *     neither a further top-level boundary nor a single banner comment.
 */
const BOUNDARY_TIERS = [
  (line) => /^(export\s|async\s+function\s|function\s|const\s|let\s|var\s|class\s|\/\*\*)/.test(line),
  (line) => /^\s*\/\/ [─-]{2,}/.test(line),
  (line, prevLine) => prevLine !== undefined && prevLine.trim() === '' && line.trim() !== '',
];

/** One pass: chunk `lines` at the given tier's boundaries, respecting `budget`. */
function chunkAtTier(lines, tier, budget) {
  const isBoundary = BOUNDARY_TIERS[tier];
  const parts = [];
  let cur = [];
  let prevLine;
  const flush = () => { if (cur.length) { parts.push(cur.join('\n')); cur = []; } };
  for (const line of lines) {
    // Start a new part only AT a boundary, and only once the current one is
    // already large enough to be worth closing. Deliberately generous: a
    // missed boundary only makes a part larger, and the size check is what
    // actually bounds it.
    if (cur.length && isBoundary(line, prevLine) && estimateTokens(cur.join('\n')) > budget * 0.6) flush();
    cur.push(line);
    prevLine = line;
  }
  flush();
  return parts;
}

/**
 * Split ONE body under `budget`, escalating through `BOUNDARY_TIERS` only for
 * the regions that still need it. Pure line-partitioning — LOSSLESS by
 * construction, since every tier partitions `lines` into consecutive,
 * non-overlapping runs and `join('\n')` of the result always reconstructs the
 * input exactly.
 *
 * @returns {string[]|null} parts, or `null` if no tier could shrink a region —
 *   a single line/statement that alone exceeds the budget, which real source
 *   essentially never produces.
 */
function splitBody(body, budget, tier = 0) {
  if (estimateTokens(body) <= budget) return [body];
  if (tier >= BOUNDARY_TIERS.length) return null;
  const chunks = chunkAtTier(body.split('\n'), tier, budget);
  if (chunks.length <= 1) return splitBody(body, budget, tier + 1); // this tier found nothing — escalate
  const out = [];
  for (const c of chunks) {
    if (estimateTokens(c) <= budget) { out.push(c); continue; }
    // A chunk THIS tier produced is still oversized (one huge declaration, or
    // one section with no banner inside it) — escalate only that region, one
    // tier coarser. Re-trying the SAME tier would find the same boundaries and
    // loop forever; skipping straight to tier+1 is also correct because a
    // finer tier's regex (column-0 declarations) structurally cannot match
    // inside an already-indented region.
    const sub = splitBody(c, budget, tier + 1);
    if (sub === null) return null;
    out.push(...sub);
  }
  return out;
}

/**
 * Split ONE oversized file into parts that each fit the budget.
 *
 * **Why this exists.** The budget is sound — it is derived from
 * `EXTRACT_MAX_OUTPUT_TOKENS`, because extraction output scales with input and a
 * length-truncated response is unusable — but its UNIT was the whole file, so a
 * file's SIZE decided whether its invariants could be represented at all. Size
 * correlates with invariant density, so the modules most worth indexing were
 * exactly the ones refused: on 2026-08-12 `store/runs-findings.mjs` (~23.6K
 * tokens) and `store/plans-ship.mjs` (~20.0K) — which between them own the
 * findings upsert, the write receipts, the fingerprint oracle and the
 * `upsertPlan` result contract — were absent from a 269-entry ledger for that
 * reason alone. That is selection bias, not a rounding error, and raising the
 * cap would only move the cliff.
 *
 * See `BOUNDARY_TIERS` for the escalation this delegates to. Each part keeps
 * the REAL file path, so provenance and `appliesTo` are unaffected; only the
 * prompt header says which part it is.
 *
 * @returns {{file: string, body: string, part: number, parts: number}[]}
 */
export function splitOversizedFile(fb, budget = CHUNK_TOKEN_BUDGET) {
  const parts = splitBody(fb.body, budget) ?? [fb.body]; // null → caller's over-budget check reports it
  return parts.map((body, i) => ({ file: fb.file, body, part: i + 1, parts: parts.length }));
}

/**
 * Which files are genuinely covered by a run — ALL-OR-NOTHING per file.
 *
 * Pure and exported because this is where splitting could cause silent data
 * loss: `reconcile` scoped-REPLACES a covered file's requirements, so marking a
 * file covered after only some of its parts came back would delete the
 * invariants the failed parts carry. That is the same shape as the existing
 * per-batch coverage rule (a failed batch's files are not covered, Gemini
 * wrongly_dismissed H1) — splitting just made it possible one level down.
 *
 * @param {Map<string, number>} required - parts needed per file
 * @param {Map<string, number>} succeeded - parts that came back per file
 * @returns {string[]} files safe to mark covered
 */
export function computeCovered(required, succeeded) {
  const covered = [];
  for (const [file, need] of required) {
    const got = succeeded.get(file) ?? 0;
    if (got >= need) covered.push(file);
    else if (got > 0) {
      process.stderr.write(
        `  [requirements] WARN: ${file} extracted ${got}/${need} part(s) — NOT marked covered, `
        + 'so its existing requirements are preserved rather than replaced by a partial set\n',
      );
    }
  }
  return covered;
}

/** Split files into batches whose combined token estimate fits the budget. */
function batchFiles(fileBodies) {
  const batches = [];
  let cur = [];
  let curTok = 0;
  for (const fb of fileBodies) {
    const t = estimateTokens(fb.body);
    if (cur.length && curTok + t > CHUNK_TOKEN_BUDGET) { batches.push(cur); cur = []; curTok = 0; }
    cur.push(fb);
    curTok += t;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/**
 * Run one extraction pass over all batches.
 * @returns {Promise<{items: object[], covered: Set<string>}>} `covered` lists
 *   only files whose batch SUCCEEDED — a file from a failed batch must NOT be
 *   reported as covered, or `reconcile` would scoped-replace its prior
 *   requirements with an empty set (silent data loss — Gemini wrongly_dismissed H1).
 */
async function extractOneRun(batches, model, timeoutMs, call, usage) {
  const items = [];
  const covered = new Set();
  let batchesFailed = 0;
  // A split file is covered only when EVERY part succeeded. Counting parts
  // required vs parts succeeded, rather than adding to `covered` per batch, is
  // the whole safety of splitting: `reconcile` scoped-REPLACES a covered file's
  // requirements, so marking a file covered on a partial extraction would
  // delete the invariants its failed parts carry — the same silent-loss shape
  // the per-batch coverage rule already exists to prevent, one level down.
  const partsRequired = new Map();
  const partsSucceeded = new Map();
  for (const batch of batches) {
    for (const fb of batch) partsRequired.set(fb.file, Math.max(partsRequired.get(fb.file) ?? 0, fb.parts ?? 1));
  }
  for (let bi = 0; bi < batches.length; bi++) {
    const batch = batches[bi];
    const tag = `batch ${bi + 1}/${batches.length}`;
    try {
      const code = batch.map((fb) => {
        // Name the part in the header so the model knows it is reading a
        // fragment and does not assert invariants about "the whole file".
        const header = (fb.parts ?? 1) > 1 ? `${fb.file} (part ${fb.part}/${fb.parts})` : fb.file;
        return `\n### ${header}\n\`\`\`\n${fb.body}\n\`\`\``;
      }).join('\n');
      const r = await call({ topic: `${EXTRACTION_PROMPT}\n\nFILES:${code}`, model, maxTokens: EXTRACT_MAX_OUTPUT_TOKENS, timeoutMs });
      addUsage(usage, r);
      if (r.state !== 'success') throw new Error(`LLM call ${r.state}: ${r.errorMessage || ''}`);
      let parsed;
      try {
        parsed = parseLlmJson(r.text);
      } catch (err) {
        throw new Error(`non-JSON response: ${err.message}`);
      }
      // Top-level shape guard — a response with no `requirements` array is a
      // FAILED batch, not a successful-but-empty one (audit H3/H5): the
      // throw routes to the catch, increments `batchesFailed`, and an
      // all-malformed run therefore fails outright instead of silently
      // producing an empty candidates file.
      if (!Array.isArray(parsed?.requirements)) {
        throw new Error("response missing a top-level 'requirements' array");
      }
      // Per-item validation at the LLM boundary (audit M4/M12): a single
      // malformed item (bad `kind`, missing `assertion`) is dropped with a
      // warning rather than allowed to poison the whole merge/candidates file.
      let dropped = 0;
      for (const it of parsed.requirements) {
        const v = RawExtractionItemSchema.safeParse(it);
        if (v.success) items.push(v.data);
        else dropped++;
      }
      if (dropped > 0) {
        process.stderr.write(`  [requirements] WARN: dropped ${dropped} malformed extraction item(s) from ${tag}\n`);
      }
      // The batch succeeded — record each part. Coverage is decided below,
      // once every batch has run, so a file split across batches is only
      // covered when all of its parts got through.
      for (const fb of batch) partsSucceeded.set(fb.file, (partsSucceeded.get(fb.file) ?? 0) + 1);
    } catch (err) {
      // A batch failure must NOT discard items already collected from earlier
      // batches in this run (audit M4) — count it and carry on. The run only
      // fails outright if EVERY batch failed. The failed batch's files are
      // deliberately NOT added to `covered`.
      batchesFailed++;
      process.stderr.write(`  [requirements] WARN: extraction ${tag} failed — ${err.message}\n`);
    }
  }
  if (batchesFailed > 0 && batchesFailed === batches.length) {
    throw new Error(`all ${batches.length} extraction batch(es) failed`);
  }
  for (const f of computeCovered(partsRequired, partsSucceeded)) covered.add(f);
  return { items, covered };
}

const fileOf = (it) => it.provenance?.[0]?.file ?? 'unknown';
const pairItem = (it) => ({ assertion: it.assertion, anchor: it.provenance?.[0]?.anchor ?? '' });

/**
 * Pair the reads left to right: the clusters so far against the next read, per file. Returns the `same` pairs as
 * `[run, index]` references for ONE `mergeRequirements` call; a group the model could not answer is counted in
 * `stats.fallbackGroups` and merges by word overlap.
 *
 * @param {object[][]} reads
 * @param {{call: Function}} deps
 */
export async function pairReads(reads, { call }) {
  let stats = newPairingStats();
  const samePairs = [];
  const judged = [];
  const valid = (run) => (reads[run] || []).map((item, i) => ({ item, ref: [run, i] })).filter((x) => x.item?.assertion && x.item.kind);
  let clusters = reads.length ? valid(0) : [];
  for (let k = 1; k < reads.length; k++) {
    const right = valid(k);
    const files = [...new Set(right.map((x) => fileOf(x.item)))].sort();
    const sets = files.map((f) => ({ f, left: clusters.filter((x) => fileOf(x.item) === f), right: right.filter((x) => fileOf(x.item) === f) }))
      .filter((x) => x.left.length > 0);
    const out = await pairRequirements({
      call, groups: sets.map((x) => ({ key: x.f, file: x.f, left: x.left.map((y) => pairItem(y.item)), right: x.right.map((y) => pairItem(y.item)) })),
    });
    stats = mergePairingStats(stats, out.stats);
    const absorbed = new Set();
    out.groups.forEach((g, gi) => {
      if (!g.fallback) judged.push({ run: k, file: sets[gi].f });
      for (const p of g.pairs) {
        if (p.relation !== 'same') continue;
        samePairs.push({ a: sets[gi].left[p.l].ref, b: sets[gi].right[p.r].ref });
        absorbed.add(sets[gi].right[p.r]);
      }
    });
    clusters = [...clusters, ...right.filter((x) => !absorbed.has(x))];
  }
  return { samePairs, judged, stats };
}

/**
 * Extract de-facto requirements from `files`.
 *
 * @param {object} args
 * @param {string[]} args.files - repo-relative paths
 * @param {string} [args.baseDir]
 * @param {number} [args.runs=2]
 * @param {number} [args.timeoutMs=120000]
 * @param {Function} [args.call] extraction provider call (default `callOpenAI`; injected in tests)
 * @param {Function} [args.pairCall] pairing call (default: the production pairing call)
 * @returns {Promise<{candidates: object[], coveredFiles: string[], fileHashes: Record<string, string>, runsSucceeded: number, runsRequested: number,
 *   pairing: object, usage: object}>} `usage` is extraction only; `pairing.usage` is the pairing calls
 */
export async function extractRequirements({ files, baseDir = process.cwd(), runs = 2, timeoutMs = 120_000, call = callOpenAI, pairCall = null }) {
  if (!Array.isArray(files) || files.length === 0) throw new Error('extractRequirements: files required');

  // Sensitive-egress guard — refuse user-specified sensitive paths before
  // ANY content is read or sent to the LLM (audit R2-H4). `--files` is
  // user-supplied, so every path is ALSO repo-root-contained (audit H2/H4):
  // a `../escape` or symlink-out target must never be read or sent.
  const repoRoot = (() => {
    try { return fs.realpathSync(path.resolve(baseDir)); }
    catch { return path.resolve(baseDir); }
  })();
  const escapesRoot = (p) => p !== repoRoot && !p.startsWith(repoRoot + path.sep);
  // A refusal names its file and carries a code, so a caller that works through many files (the refresh) can leave the one
  // refused file out and go on. Every refusal happens BEFORE any file is sent anywhere.
  const refuse = (message, file) => Object.assign(new Error(message), { code: 'PATH_REFUSED', file });
  let fileBodies = [];
  // The hash of what was read, taken from the SAME bytes the model is shown (before redaction): a later edit on disk
  // cannot make a rule look fresher than the text it came from.
  const hashes = new Map();
  for (const f of files) {
    const rel = String(f).replace(/\\/g, '/');
    // Lexical containment FIRST — reject `../` escapes before any FS access.
    const abs = path.resolve(repoRoot, rel);
    if (escapesRoot(abs)) {
      throw refuse(`refusing a path that escapes the repo root: ${rel}`, f);
    }
    if (isPathSensitive(rel)) {
      throw refuse(`refusing to extract from a sensitive path: ${rel}`, f);
    }
    if (!fs.existsSync(abs)) throw refuse(`file not found: ${rel}`, f);
    // Symlink guard — resolve the REAL target and re-check BOTH escape and
    // sensitivity on it (audit H2/H4): a benign-named in-repo symlink can
    // still point at a sensitive file (e.g. `innocent.mjs` → `.env`), which
    // the lexical-name `isPathSensitive(rel)` check above cannot catch.
    let realAbs = abs;
    try { realAbs = fs.realpathSync(abs); } catch { /* keep lexical abs */ }
    if (escapesRoot(realAbs)) {
      throw refuse(`refusing a path whose symlink target escapes the repo root: ${rel}`, f);
    }
    const realRel = path.relative(repoRoot, realAbs).replace(/\\/g, '/');
    if (isPathSensitive(realRel)) {
      throw refuse(`refusing a path whose resolved target is sensitive: ${rel} → ${realRel}`, f);
    }
    // Defence-in-depth: redact any secret-shaped content from the body.
    const bytes = fs.readFileSync(abs);
    hashes.set(rel, contentHash(bytes));
    fileBodies.push({ file: rel, body: redactSecrets(bytes.toString('utf-8')) });
  }

  // A single file larger than the chunk budget used to fail the whole run with
  // "split or exclude them" (audit M10). Refusing beat truncating, but it made
  // FILE SIZE the thing that decides whether a module's invariants can exist in
  // the ledger — and the biggest modules are the invariant-dense ones. So split
  // it here instead: the budget still binds (it protects the output ceiling),
  // the unit is just no longer a whole file.
  const expanded = [];
  for (const fb of fileBodies) {
    if (estimateTokens(fb.body) <= CHUNK_TOKEN_BUDGET) { expanded.push({ ...fb, part: 1, parts: 1 }); continue; }
    const parts = splitOversizedFile(fb);
    // A single top-level declaration bigger than the budget cannot be split
    // further without cutting mid-construct, which would hand the extractor a
    // fragment with no invariants in it. That still fails fast, loudly.
    const stillOver = parts.filter((p) => estimateTokens(p.body) > CHUNK_TOKEN_BUDGET);
    if (stillOver.length) {
      throw new Error(
        `${fb.file}: a single top-level declaration exceeds the ${CHUNK_TOKEN_BUDGET}-token `
        + 'extraction budget and cannot be split at a declaration boundary — split the FUNCTION, or exclude the file',
      );
    }
    process.stderr.write(`  [requirements] ${fb.file} split into ${parts.length} part(s) to fit the extraction budget\n`);
    expanded.push(...parts);
  }
  fileBodies = expanded;

  // The reviewed, priced pool, never the live catalog: it can resolve to a premium SKU at 8x the price.
  const model = resolveModel('latest-gpt');
  const batches = batchFiles(fileBodies);
  const usage = newUsage();

  const settled = await Promise.allSettled(
    Array.from({ length: runs }, () => extractOneRun(batches, model, timeoutMs, call, usage)),
  );
  const ok = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
  const failed = settled.length - ok.length;
  if (ok.length === 0) {
    throw new Error(`all ${runs} extraction run(s) failed — no candidates produced`);
  }
  if (failed > 0) {
    process.stderr.write(`  [requirements] WARN: ${failed}/${runs} extraction run(s) failed — degraded result\n`);
  }

  // `coveredFiles` is the union of files whose batch SUCCEEDED in at least
  // one run — a file every run failed to extract is NOT reported as covered,
  // so `reconcile` leaves its prior requirements untouched instead of
  // scoped-replacing them with nothing (Gemini wrongly_dismissed H1).
  const coveredFiles = [...new Set(ok.flatMap((o) => [...o.covered]))].sort();

  // `seenInRuns` is counted over the runs that ACTUALLY succeeded.
  const reads = ok.map((o) => o.items);
  const paired = reads.length > 1
    ? await pairReads(reads, { call: pairCall ?? await defaultPairingCall({ timeoutMs }) })
    : { samePairs: [], judged: [], stats: newPairingStats() };
  const candidates = mergeRequirements(reads, ok.length, paired);
  // Degraded extraction (fewer runs succeeded than requested) — no item can
  // honestly be `high` confidence on a shrunken comparison set (audit L3).
  if (ok.length < runs) {
    for (const c of candidates) {
      if (c.confidence === 'high') c.confidence = 'medium';
    }
  }
  // A hash only for a file that is covered: a half-read file must never look current.
  const fileHashes = Object.fromEntries(coveredFiles.filter((f) => hashes.has(f)).map((f) => [f, hashes.get(f)]));
  return { candidates, coveredFiles, fileHashes, runsSucceeded: ok.length, runsRequested: runs, pairing: paired.stats, usage };
}
