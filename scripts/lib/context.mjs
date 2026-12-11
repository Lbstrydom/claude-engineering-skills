/**
 * @fileoverview Project context and repo profiling utilities.
 * Handles CLAUDE.md reading, audit brief generation (LLM-assisted),
 * repo scanning/profiling, pass-specific context extraction, and history building.
 * @module scripts/lib/context
 */

import { geminiClientOptions, geminiRequestConfig } from './gemini-client.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { semanticId, setRepoProfileCache } from './findings.mjs';
import { briefConfig } from './config.mjs';
import { SOURCE_CODE_EXTENSIONS } from './file-taxonomy.mjs';
import { condenseBySection, formatSectionCoverage } from './instruction-sections.mjs';
import { readClassifiedFile } from './path-validation.mjs';
import { detectPythonUi, isPythonTestPath, PYTHON_UI_FRAMEWORKS } from './python-ui-detect.mjs';

// ── Module-Level Caches ─────────────────────────────────────────────────────

let _repoProfileCache = null;
let _auditBriefCache = null;
let _claudeMdCache = null;

/** Get the cached repo profile (or null if not yet generated). */
export function getRepoProfileCache() {
  return _repoProfileCache;
}

/** Get the cached audit brief (or null if not yet generated). */
export function getAuditBriefCache() {
  return _auditBriefCache;
}

/** Get the cached CLAUDE.md content (or null if not yet read). */
export function getClaudeMdCache() {
  return _claudeMdCache;
}

// ── Private Helpers ─────────────────────────────────────────────────────────

// Search order: AGENTS.md (canonical, cross-tool standard) first. Slim
// CLAUDE.md typically just imports AGENTS.md, so reading AGENTS.md directly
// avoids the chicken-and-egg of resolving @./AGENTS.md imports here.
// Falls through to CLAUDE.md (legacy/full content), legacy mixed-case
// Agents.md, then Copilot instructions.
const INSTRUCTION_FILE_CANDIDATES = [
  'AGENTS.md',
  'CLAUDE.md',
  'Agents.md',                           // legacy mixed-case (case-sensitive FS)
  '.github/copilot-instructions.md',
];

/**
 * Read and cache the project's instruction file. Tries AGENTS.md first
 * (cross-tool canonical), falls back to CLAUDE.md / legacy / Copilot.
 * If both AGENTS.md and a non-trivial CLAUDE.md are present, AGENTS.md
 * wins because the slim-CLAUDE.md+@import pattern means CLAUDE.md is
 * usually just a 30-line addendum.
 * @returns {string} File content, or empty string if not found
 */
function _getClaudeMd() {
  if (_claudeMdCache !== null) return _claudeMdCache;
  _claudeMdCache = _resolveInstructionFile()?.content ?? '';
  return _claudeMdCache;
}

/**
 * Helper: get the path of the found instruction file (not the content).
 * @returns {string|null} Path to instruction file, or null
 */
function _getClaudeMdPath() {
  return _resolveInstructionFile()?.path ?? null;
}

let _instructionFile; // undefined = not yet resolved; null = none readable

/**
 * The first readable instruction file, resolved ONCE through the
 * sensitive-path oracle (`readClassifiedFile` → `resolveAndClassify`).
 *
 * This is a Tier-3 egress read: the content becomes the audit brief and the
 * project context sent to a third-party LLM. `existsSync` + `readFileSync` on
 * the bare name followed an `AGENTS.md` symlink anywhere — out of the repo, or
 * onto `.env` inside it — and shipped the target (INC-001 class). A candidate
 * that is refused (escaping, sensitive, unresolvable) is skipped LOUDLY and the
 * next one is tried; it is never read.
 *
 * @returns {{path: string, content: string} | null}
 */
function _resolveInstructionFile() {
  if (_instructionFile !== undefined) return _instructionFile;
  // Canonical root, so a checkout reached through a symlink/junction contains
  // its own files (the realpath of each candidate is compared against it).
  let repoRoot = process.cwd();
  try { repoRoot = fs.realpathSync(repoRoot); } catch { /* keep the lexical cwd */ }
  for (const name of INSTRUCTION_FILE_CANDIDATES) {
    const v = readClassifiedFile({ repoRoot, candidate: name });
    if (v.ok) {
      _instructionFile = { path: v.canonical, content: v.content };
      return _instructionFile;
    }
    if (v.reason !== 'not-found') {
      process.stderr.write(`  [context] ${name} not read (${v.reason}) — it is never sent to a model\n`);
    }
  }
  _instructionFile = null;
  return _instructionFile;
}

/**
 * Phase A: Regex pre-extraction of structured facts from CLAUDE.md.
 * Deterministic, zero-cost, works offline. Returns dep versions + stack info.
 * @param {string} content - Raw CLAUDE.md content
 * @returns {string} Structured facts (~200-500 chars)
 */
function _extractRegexFacts(content) {
  const facts = [];

  // 1. Stack/runtime line
  const stackMatch = content.match(/\*\*(?:Stack|Runtime|Purpose)\*\*:\s*(.+)/i);
  if (stackMatch) facts.push(`Stack: ${stackMatch[1].trim()}`);

  // 2. Dependencies from markdown tables: | package | version | ...
  const depLines = [];
  // Match dep table rows: | package | version | notes |
  // Version must start with a digit or ^/~ (excludes prose like "5-pass" or headers)
  const tableRowRegex = /\|\s*`?(@?[\w/.-]+)`?\s*\|\s*\*?\*?([~^]?\d+\.\d+[\d.]*\S*)\*?\*?\s*\|(.*)$/gm;
  let match;
  while ((match = tableRowRegex.exec(content)) !== null) {
    const pkg = match[1].trim();
    const ver = match[2].trim();
    const notes = match[3].replaceAll(/\|/g, '').trim();
    // Skip table headers
    if (pkg === 'Package' || pkg === 'Variable' || ver === 'Version' || /^-+$/.test(ver)) continue;
    const line = notes ? `${pkg}@${ver} — ${notes.slice(0, 80)}` : `${pkg}@${ver}`;
    depLines.push(line);
  }
  // Also check inline bold format: **package**: version
  // Package must contain lowercase letter (excludes metrics like MRR, HIT@1)
  // Version must have at least one dot (excludes bare numbers)
  const inlineDepRegex = /\*\*(`?[\w@/.-]+`?)\*\*:\s*(?:version\s+)?(\d+\.\d+[\d.]*\S*)/gi;
  while ((match = inlineDepRegex.exec(content)) !== null) {
    const pkg = match[1].replaceAll(/`/g, '');
    const ver = match[2];
    if (/[a-z]/.test(pkg) && !depLines.some(l => l.startsWith(pkg))) depLines.push(`${pkg}@${ver}`);
  }
  if (depLines.length > 0) facts.push(`Dependencies:\n${depLines.map(l => `  ${l}`).join('\n')}`);

  // 3. Fallback: read package.json if no deps found
  if (depLines.length === 0) {
    try {
      const pkgPath = path.resolve('package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        const pkgLines = Object.entries(deps).slice(0, 15).map(([k, v]) => `  ${k}@${v}`);
        if (pkgLines.length > 0) facts.push(`Dependencies (from package.json):\n${pkgLines.join('\n')}`);
      }
    } catch { /* ignore */ }
  }

  return facts.join('\n');
}

// ── Section-wise condensation (upstream 477617f6) ───────────────────────────
// Every reader of the instruction file used to take its HEAD, silently. They
// now condense it by section (`instruction-sections.mjs`) and say how much
// they read. The budgets are unchanged — that was never the fix.

/** Chars of the instruction file handed to the LLM legs (~12K tokens). */
const BRIEF_LLM_INPUT_CHARS = 48_000;
/** Chars of raw instruction file in the no-LLM / no-brief fallbacks. */
const BRIEF_REGEX_FALLBACK_CHARS = 1_500;
const BRIEF_RAW_FALLBACK_CHARS = 2_000;
const PASS_CONTEXT_FALLBACK_CHARS = 2_000;
const PROJECT_CONTEXT_FALLBACK_CHARS = 4_000;

/** Name of the instruction file for the coverage line. */
function _instructionLabel() {
  const p = _getClaudeMdPath();
  return p ? path.basename(p) : 'instruction file';
}

/**
 * Raw instruction-file context for a no-brief reader: condensed by section,
 * prefixed with its coverage line.
 */
function _rawContext(content, budget) {
  const { text, coverage } = condenseBySection(content, budget);
  return `> ${formatSectionCoverage(coverage, _instructionLabel())}\n\n${text}`;
}

const BRIEF_SYSTEM_PROMPT = `You are extracting an audit brief from a project's developer guidelines document.
Produce a CONCISE reference that a code auditor needs to avoid false positives.

## What to extract (use these exact headings):

### Dependencies & Versions
List every dependency with its EXACT version and any API-breaking notes (e.g., "Zod 4 uses _def.type NOT _def.typeName").

### Coding Rules
- Required patterns (async/await, scoping, auth, database query patterns)
- Forbidden patterns (things marked "Do NOT", "Never", "WRONG")
- Critical constraints (sections marked "CRITICAL")

### Architecture
- How modules interact (1-2 sentences)
- Key invariants (e.g., "all row-scoped queries must filter by the tenant key")

### Naming Conventions
- File, variable, function, CSS naming rules (one line each)

### Testing
- Test commands and key rules (mock patterns, isolation)

## Rules
- Be THOROUGH — include ALL do/don't rules, not just the first few
- Include exact version numbers — auditors need these to avoid false positives
- No deployment instructions, environment variables, MCP configs, or Git conventions
- No code examples — just the rules/patterns
- Target 800-1200 characters`;

// ── Brief-generation budget (WS-B1) ─────────────────────────────────────────
//
// Brief generation is OPTIONAL context enrichment: its failure costs a slightly
// worse audit prompt, and the regex-only brief is a complete fallback. It must
// therefore never be able to block an audit — but it could. `initAuditBrief()`
// is awaited inline by `openai-audit.mjs` with no watchdog of its own (unlike
// `gemini-review.mjs`, which at least has a 600s hard deadline), so a hung
// provider hung the whole GPT audit. Observed as an exit-143 in a harness
// environment; the `.catch(() => {})` at one call site catches a rejection,
// which a hang is not.
//
// The transports can already be bounded — `messages.create(params, {timeoutMs})`
// is honoured by both backends, and the cli path additionally kills the process
// tree (taskkill /T /F on Windows) with SIGTERM→force escalation. What was
// missing is a budget at THIS seam: the cli default is 120s (sized for real
// generation work, far too long for optional enrichment), and the Gemini leg
// had no bound at all.
//
// Contract:
//   - ONE wall-clock deadline for the whole step, started once.
//   - Each attempt gets min(perAttempt, remaining); below a floor the next
//     provider is SKIPPED rather than started with no room to succeed.
//   - Timeout is a one-line note plus fallback, never an error.

const BRIEF_TOTAL_TIMEOUT_MS = Number(process.env.BRIEF_TOTAL_TIMEOUT_MS) || 30_000;
const BRIEF_ATTEMPT_TIMEOUT_MS = Number(process.env.BRIEF_ATTEMPT_TIMEOUT_MS) || 20_000;
const BRIEF_MIN_ATTEMPT_MS = 2_000;

/**
 * The Haiku leg's failure text. On the Azure work profile a bare "401" read as
 * noise for days (ai-organiser, 21-25 Oct 2026: the brief step never ran) because
 * it named neither the endpoint nor which env var supplied the credential. The
 * route report names both, and says when the credential is shared across
 * services — the actual defect there.
 * @param {any} err
 * @param {object} [cfg] - azureConfig override (tests)
 * @returns {Promise<string>}
 */
export async function describeBriefClaudeFailure(err, cfg) {
  const { azureConfig } = await import('./config.mjs');
  const effective = cfg ?? azureConfig;
  if (!effective?.claudeRoute) return err?.message || String(err);
  const { describeTransportFailure } = await import('./azure-route-report.mjs');
  return describeTransportFailure(err, 'azure-claude', effective);
}

/**
 * Phase B: LLM condensation of CLAUDE.md into audit-relevant facts.
 * Fallback chain: Claude Haiku -> Gemini Flash -> null (regex-only).
 * Haiku is primary (better quality, captures all constraints).
 *
 * Bounded by a total deadline — see the budget note above. Never throws.
 *
 * @param {string} condensed - instruction file ALREADY condensed by section
 *   (`condenseBySection`); this function no longer slices it
 * @returns {Promise<string|null>} LLM-generated brief, or null on failure
 */
async function _llmCondense(condensed) {
  const userContent = `Extract an audit brief from this developer guidelines document:\n\n${condensed}`;

  const deadlineAt = Date.now() + BRIEF_TOTAL_TIMEOUT_MS;
  const remaining = () => deadlineAt - Date.now();
  /** Budget for the next attempt, or null when there is no useful room left. */
  const budgetFor = (label) => {
    const left = remaining();
    if (left < BRIEF_MIN_ATTEMPT_MS) {
      process.stderr.write(`  [brief] skipping ${label} — ${(left / 1000).toFixed(1)}s left of the ${BRIEF_TOTAL_TIMEOUT_MS / 1000}s budget\n`);
      return null;
    }
    return Math.min(BRIEF_ATTEMPT_TIMEOUT_MS, left);
  };

  /**
   * Race a provider call against the attempt budget. The underlying call is
   * ALSO given the budget (so the transport aborts its own request/child); the
   * race is the backstop for a transport that ignores it. A raced-out promise
   * gets a `.catch` attached at race time so a late rejection can never surface
   * as an unhandled rejection after we have moved on.
   */
  const withBudget = async (promise, ms, label) => {
    let timer;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} exceeded its ${(ms / 1000).toFixed(0)}s brief budget`)), ms);
    });
    promise.catch(() => {});           // consume a late rejection
    try {
      return await Promise.race([promise, guard]);
    } finally {
      clearTimeout(timer);
    }
  };

  // Try Claude Haiku first (better quality — captures all constraints)
  // `cli` backend (CLAUDE_BACKEND=cli) routes via `claude -p` so this draws
  // from the Max 20x Agent SDK credit instead of the raw-API meter.
  // Availability is a ROUTE question, never a public-env-var one: an Azure work
  // profile reaches Claude through its own endpoint and never sets
  // ANTHROPIC_API_KEY, so the old raw-key test skipped this branch outright on a
  // corporate tenant and the brief silently degraded to Gemini (AGENTS.md,
  // "An availability gate must ask whether a ROUTE exists").
  const { claudeAvailability } = await import('./anthropic-client.mjs');
  // `'sdk'`, not the ambient backend: the Claude leg is pinned to sdk (it
  // passes `system`), so the ambient answer would be `true` on a keyless cli
  // install and this leg would raise a credential error instead of letting the
  // Gemini leg below serve the brief.
  // `claudeAvailability`, not the bare oracle: `isClaudeAvailableFor` THROWS
  // on an Azure profile whose endpoint is set but whose credential is missing
  // (pinned in tests/anthropic-pin-on-azure.test.mjs). This is an OPTIONAL
  // capability inside no try block, so on such an install the broken tenant
  // took the whole command down. Degrades with the reason named — never a
  // silent false, which would report a misconfigured route as an absent one.
  const claudeRoute = claudeAvailability('sdk');
  if (claudeRoute.error) process.stderr.write(`  [brief] Claude route unusable: ${claudeRoute.error}\n`);
  if (claudeRoute.available) {
    const budget = budgetFor('Claude');
    if (budget) {
      try {
        const { createAnthropicClient, textFromResponse } = await import('./anthropic-client.mjs');
        // PINNED `backend:'sdk'` (2026-11-15): `system` is BRIEF_SYSTEM_PROMPT,
        // the entire output contract for this brief, and the cli backend does
        // not honour it. The seam throws on it, and the gate above was switched
        // to `isClaudeAvailableFor('sdk')` so a keyless cli install falls
        // through to the Gemini leg instead of raising a credential error.
        const anthropic = await createAnthropicClient({ backend: 'sdk' });
        const model = briefConfig.claudeModel;
        process.stderr.write(`  [brief] Generating via ${model}...\n`);
        const startMs = Date.now();
        // The guard and the transport share a budget, so the guard can fire
        // first on event-loop timing — leaving the request running while we
        // fall through to Gemini. Abort explicitly on race-loss, symmetric
        // with the Gemini leg below.
        const controller = new AbortController();
        const response = await withBudget(
          anthropic.messages.create({
            model,
            // 4000, not 2000. MEASURED 2026-11-15 against AGENTS.md as the user
            // turn: at 2000 this model spent the WHOLE budget on a thinking
            // block (`stop_reason: max_tokens`, thinking_tokens 2000, zero text
            // blocks) and the leg silently produced nothing. At 4000 it returns
            // `end_turn` with thinking 763-1721 and 2215-3271 chars of text,
            // and the brief is capped at 3000 chars anyway. Same class as
            // `summaryMaxTokens`: a ceiling must be sized to the answer plus
            // whatever the model spends getting there.
            max_tokens: 4000,
            system: BRIEF_SYSTEM_PROMPT,
            messages: [{ role: 'user', content: userContent }]
          }, { timeoutMs: budget, signal: controller.signal }),
          budget,
          model,
        ).catch((err) => { controller.abort(); throw err; });
        // `textFromResponse`, not `content[0].text`. A thinking-capable model
        // puts a `thinking` block first, which has no `.text`, so the index-0
        // read returned undefined from a perfectly good response — and the log
        // below reported "(0 chars)" as though the model had answered. This leg
        // had been dead in every audit run for that reason. The reader lives at
        // the seam because three call sites had this bug independently.
        const text = textFromResponse(response).trim();
        const why = text ? '' : ` [no text block: stop_reason=${response.stop_reason}, blocks=${(response.content || []).map((b) => b?.type).join('+') || 'none'}]`;
        process.stderr.write(`  [brief] ${model} done in ${((Date.now() - startMs) / 1000).toFixed(1)}s (${text?.length ?? 0} chars)${why}\n`);
        if (text && text.length > 100) return text.slice(0, 3000); // Cap at 3000 chars
      } catch (err) {
        process.stderr.write(`  [brief] Claude Haiku failed: ${await describeBriefClaudeFailure(err)} — trying Gemini Flash\n`);
      }
    }
  }

  // Fallback: Gemini Flash
  if (process.env.GEMINI_API_KEY) {
    const budget = budgetFor('Gemini');
    if (budget) {
      try {
        const { GoogleGenAI } = await import('@google/genai');
        const ai = new GoogleGenAI(geminiClientOptions());
        const model = briefConfig.geminiModel;
        process.stderr.write(`  [brief] Generating via ${model}...\n`);
        const startMs = Date.now();
        const controller = new AbortController();
        const response = await withBudget(
          ai.models.generateContent({
            model,
            contents: userContent,
            config: geminiRequestConfig({
              systemInstruction: BRIEF_SYSTEM_PROMPT,
              maxOutputTokens: 4000,
              abortSignal: controller.signal,
            })
          }),
          budget,
          model,
        ).catch((err) => { controller.abort(); throw err; });
        const text = response.text?.trim();
        process.stderr.write(`  [brief] ${model} done in ${((Date.now() - startMs) / 1000).toFixed(1)}s (${text?.length ?? 0} chars)\n`);
        if (text && text.length > 100) return text.slice(0, 3000);
      } catch (err) {
        process.stderr.write(`  [brief] Gemini Flash failed: ${err.message}\n`);
      }
    }
  }

  return null; // Both failed — caller uses regex-only
}

// ── Pass-Specific Addendum ───────────────────────────────────────────────────

const PASS_ADDENDUM_PATTERNS = {
  structure: ['Code Organisation'],
  wiring: ['API Design'],
  backend: ['Data Integrity', 'Multi-User', 'PostgreSQL'],
  frontend: ['Frontend Patterns', 'Content Security Policy'],
  sustainability: ['Testing'],
  plan: [],
  rebuttal: [],
  review: []
};

/**
 * Extract a small pass-specific addendum from the raw CLAUDE.md.
 * Supplements the brief with details only relevant to one pass.
 * @param {string} passName
 * @returns {string} ~200-500 chars of pass-specific context, or empty string
 */
function _getPassAddendum(passName) {
  const content = _getClaudeMd();
  if (!content) return '';

  const patterns = PASS_ADDENDUM_PATTERNS[passName];
  if (!patterns || patterns.length === 0) return '';

  const sections = [];
  for (const pat of patterns) {
    const regex = new RegExp(`(## ${pat}[\\s\\S]*?)(?=\\n## [A-Z]|$)`, 'i');
    const match = content.match(regex);
    if (match) sections.push(match[1].slice(0, 500));
  }
  return sections.join('\n\n').slice(0, 800);
}

// ── Session Context Cache ────────────────────────────────────────────────────
// Cross-round cache: persists brief + repoProfile to a temp file so that R2, R3
// etc. can skip the 10s brief-generation step. Cache key is the repo fingerprint
// (SHA-256 of package.json + CLAUDE.md + file inventory) so stale caches from a
// different repo or after deps change self-invalidate automatically.

/**
 * Attempt to load a previously-generated brief + repoProfile from a session
 * cache file. Populates the module-level caches if the fingerprint matches.
 * @param {string} cachePath - e.g. /tmp/audit-12345-ctx.json
 * @returns {boolean} true if cache was loaded (brief + profile hydrated), false otherwise
 */
export function loadSessionCache(cachePath) {
  if (!cachePath) return false;
  try {
    const raw = fs.readFileSync(path.resolve(cachePath), 'utf-8');
    const cached = JSON.parse(raw);

    // Stale-check: compare fingerprint against current repo state.
    // Fingerprint is computed during generateRepoProfile() — we need at minimum
    // the file inventory to build it. Do a quick lightweight hash here.
    const currentFingerprint = _quickFingerprint();
    if (cached.fingerprint && currentFingerprint && cached.fingerprint !== currentFingerprint) {
      process.stderr.write(`  [session-cache] Fingerprint mismatch — regenerating (repo changed)\n`);
      return false;
    }

    if (cached.brief) {
      _auditBriefCache = cached.brief;
    }
    if (cached.repoProfile) {
      _repoProfileCache = cached.repoProfile;
      setRepoProfileCache(_repoProfileCache);
    }
    process.stderr.write(`  [session-cache] Loaded brief (${_auditBriefCache?.length ?? 0} chars) + repo profile from ${path.basename(cachePath)}\n`);
    return true;
  } catch { /* file missing or invalid JSON — cache miss */ }
  return false;
}

/**
 * Write the current brief + repoProfile to a session cache file.
 * Called after generation so subsequent rounds in the same session reuse them.
 * No-ops silently if write fails (non-fatal).
 * @param {string} cachePath
 */
export function saveSessionCache(cachePath) {
  if (!cachePath || !_auditBriefCache) return;
  try {
    const fingerprint = _repoProfileCache?.repoFingerprint || _quickFingerprint();
    const data = {
      fingerprint,
      brief: _auditBriefCache,
      repoProfile: _repoProfileCache,
      generatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.resolve(cachePath), JSON.stringify(data), 'utf-8');
    process.stderr.write(`  [session-cache] Saved to ${path.basename(cachePath)} (fingerprint: ${fingerprint?.slice(0, 8)})\n`);
  } catch (err) {
    process.stderr.write(`  [session-cache] Save failed: ${err.message} (non-fatal)\n`);
  }
}

/**
 * Lightweight repo fingerprint — fast enough to use for cache validation.
 * Uses only package.json + CLAUDE.md (skips the full file scan).
 */
function _quickFingerprint() {
  try {
    const parts = [];
    const pkgPath = path.resolve('package.json');
    if (fs.existsSync(pkgPath)) parts.push(fs.readFileSync(pkgPath, 'utf-8'));
    const claudePath = _getClaudeMdPath();
    if (claudePath) parts.push(fs.readFileSync(claudePath, 'utf-8'));
    if (parts.length === 0) return null;
    return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
  } catch { return null; }
}

// ── Exported Functions ──────────────────────────────────────────────────────

/**
 * Generate a repo profile for audit tuning.
 * Combines file system scanning (instant) with audit brief analysis.
 * Cached per session.
 * @returns {object} Repo profile with stack, file breakdown, pass relevance, focus areas
 */
export function generateRepoProfile() {
  if (_repoProfileCache) return _repoProfileCache;

  // 1. File inventory by directory pattern
  // Source languages from the taxonomy (+ the web declaratives that drive frontend detection). A hand-kept
  // list here had no `.cs`, so a C#-only repo profiled as zero backend files and its passes were
  // announced as "not relevant".
  const codeExts = [...SOURCE_CODE_EXTENSIONS, '.css', '.html', '.sql'];
  const allFiles = [];

  function scanDir(dir, depth = 0) {
    if (depth > 5) return; // Max recursion depth
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build' || entry.name === 'obj') continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDir(fullPath, depth + 1);
        } else if (codeExts.some(ext => entry.name.endsWith(ext))) {
          allFiles.push(path.relative(path.resolve('.'), fullPath).replaceAll(/\\/g, '/'));
        }
      }
    } catch { /* permission errors, etc */ }
  }
  scanDir(path.resolve('.'));

  // 2. Classify files
  const fileBreakdown = { backend: 0, frontend: 0, config: 0, test: 0, total: allFiles.length };
  // A Python file that imports a UI framework (Streamlit and kin) draws the page itself, so it is frontend AND backend: it still
  // runs server-side, and the wiring pass needs both counts non-zero. Test files are recognised by directory and file-name
  // convention here (not by the substring rule below, which would drop `special_app.py` or `contest/app.py` as tests).
  const pythonUi = detectPythonUi(allFiles.filter((f) => f.endsWith('.py') && !isPythonTestPath(f)));
  const ownsUi = new Set(pythonUi.files);
  const frontendPath = (f) => /public\/|frontend\/|client\/|\.css$|\.html$/i.test(f);
  for (const f of allFiles) {
    if (ownsUi.has(f)) {
      fileBreakdown.frontend++;
      if (!frontendPath(f)) fileBreakdown.backend++; // a path-classified frontend file was never a backend one
    }
    else if (/test|spec|__test__|fixture|benchmark/i.test(f)) fileBreakdown.test++;
    else if (frontendPath(f)) fileBreakdown.frontend++;
    else if (/config\/|\.config\.|\.env\.|settings/i.test(f)) fileBreakdown.config++;
    else fileBreakdown.backend++;
  }

  // 3. Stack detection from package.json
  const stack = { backend: {}, frontend: {}, testing: {} };
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8'));
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

    // Backend framework
    if (allDeps.express) stack.backend.framework = 'express';
    else if (allDeps.fastify) stack.backend.framework = 'fastify';
    else if (allDeps.koa) stack.backend.framework = 'koa';
    else if (allDeps.hono) stack.backend.framework = 'hono';

    // Database
    if (allDeps.pg || allDeps['@supabase/supabase-js']) stack.backend.db = 'postgresql';
    else if (allDeps.mysql2) stack.backend.db = 'mysql';
    else if (allDeps.mongoose || allDeps.mongodb) stack.backend.db = 'mongodb';
    else if (allDeps['better-sqlite3'] || allDeps.sqlite3) stack.backend.db = 'sqlite';

    // Frontend framework
    if (allDeps.react || allDeps['react-dom']) stack.frontend.framework = 'react';
    else if (allDeps.vue) stack.frontend.framework = 'vue';
    else if (allDeps.svelte) stack.frontend.framework = 'svelte';
    else if (allDeps.angular || allDeps['@angular/core']) stack.frontend.framework = 'angular';
    else if (fileBreakdown.frontend > 0) stack.frontend.framework = 'vanilla-js';

    // Testing
    if (allDeps.vitest) stack.testing.framework = 'vitest';
    else if (allDeps.jest) stack.testing.framework = 'jest';
    else if (allDeps.mocha) stack.testing.framework = 'mocha';

    // TypeScript
    if (allDeps.typescript || allFiles.some(f => f.endsWith('.ts') || f.endsWith('.tsx'))) {
      stack.backend.typescript = true;
    }
  } catch { /* no package.json */ }
  if (pythonUi.frameworks.length > 0) {
    stack.frontend = { ...stack.frontend, framework: stack.frontend.framework ?? pythonUi.frameworks[0], language: 'python' };
  }

  // 4. Pass relevance
  // An INCOMPLETE Python UI scan that found nothing is "unknown", never "absent": the frontend and wiring passes stay on rather
  // than being switched off by a conclusion drawn from files the scan did not read.
  const uiUnknown = fileBreakdown.frontend === 0 && !pythonUi.complete;
  const passRelevance = {
    structure: true, // always useful
    wiring: (fileBreakdown.frontend > 0 || uiUnknown) && fileBreakdown.backend > 0, // only if both exist
    backend: fileBreakdown.backend > 0,
    frontend: fileBreakdown.frontend > 0 || uiUnknown,
    sustainability: true // always useful
  };

  // Why a pass is off, so the skip is a stated limit and not silence. The recognised-framework list is in the reason: a UI in
  // anything else is invisible here, and the reader needs to know that to judge "no frontend checks ran".
  const passSkips = {};
  if (!passRelevance.frontend) {
    passSkips.frontend = `no frontend files detected (path rules, or a Python file importing one of: ${PYTHON_UI_FRAMEWORKS.join(', ')}); UI code in any other framework was NOT checked by a frontend pass`;
  }
  if (!passRelevance.wiring) passSkips.wiring = 'needs both frontend and backend files; no frontend/backend wiring was checked';
  if (!passRelevance.backend) passSkips.backend = 'no backend source files detected';

  // 5. Focus areas from audit brief (if available)
  const brief = _auditBriefCache || '';
  const focusAreas = [];
  // Extract bullet points from the brief that contain keywords like "MUST", "CRITICAL", "NEVER", "always"
  const briefLines = brief.split('\n');
  for (const line of briefLines) {
    const trimmed = line.replace(/^[-*•]\s*/, '').trim();
    if (trimmed.length > 20 && trimmed.length < 200 && /\b(MUST|CRITICAL|NEVER|always|required|forbidden)\b/i.test(trimmed)) {
      focusAreas.push(trimmed);
    }
  }

  // 6. Fingerprint
  let fingerprint = 'unknown';
  try {
    const parts = [];
    const pkgPath = path.resolve('package.json');
    if (fs.existsSync(pkgPath)) parts.push(fs.readFileSync(pkgPath, 'utf-8'));
    const claudePath = _getClaudeMdPath();
    if (claudePath) parts.push(fs.readFileSync(claudePath, 'utf-8'));
    parts.push(allFiles.sort().join('\n')); // sorted file inventory
    fingerprint = crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
  } catch { /* */ }

  _repoProfileCache = {
    repoFingerprint: fingerprint,
    stack,
    fileBreakdown,
    passRelevance,
    passSkips,
    focusAreas: focusAreas.slice(0, 10), // cap at 10
    codeFiles: allFiles
  };

  // Sync cache to findings module so appendOutcome can access repoFingerprint
  setRepoProfileCache(_repoProfileCache);

  process.stderr.write(`  [repo-profile] ${allFiles.length} files (${fileBreakdown.backend} BE, ${fileBreakdown.frontend} FE, ${fileBreakdown.test} test)\n`);
  process.stderr.write(`  [repo-profile] Stack: ${JSON.stringify(stack.backend)} | Passes: ${Object.entries(passRelevance).filter(([,v]) => v).map(([k]) => k).join(', ')}\n`);
  if (pythonUi.files.length > 0) process.stderr.write(`  [repo-profile] Python UI: ${pythonUi.frameworks.join(', ')} (${pythonUi.files.length} file(s) own UI)\n`);
  if (!pythonUi.complete) process.stderr.write(`  [repo-profile] Python UI scan INCOMPLETE (${pythonUi.incomplete.join('; ')}); ${uiUnknown ? 'frontend and wiring passes kept ON because absence is unproven' : 'UI files beyond the scan may exist'}\n`);
  if (Object.keys(passSkips).length > 0) process.stderr.write(`  [repo-profile] Passes NOT run (not relevant): ${Object.entries(passSkips).map(([k, v]) => `${k} — ${v}`).join('; ')}\n`);
  if (focusAreas.length > 0) process.stderr.write(`  [repo-profile] Focus: ${focusAreas.length} priority rules\n`);

  return _repoProfileCache;
}

/**
 * Initialize the audit brief. Call once at startup before any passes run.
 * Generates a compact context brief from the project's CLAUDE.md using:
 *   Phase A: Regex extraction of deps/versions (deterministic)
 *   Phase B: LLM condensation of constraints/rules (Gemini Flash -> Claude Haiku)
 *   Fallback: regex + raw truncation if no LLM available
 * Every path condenses the instruction file BY SECTION and ends the brief with
 * a measured coverage line (upstream 477617f6).
 * @param {{condense?: (condensed: string) => Promise<string|null>}} [opts] -
 *   `condense` is a test seam (defaults to the real LLM legs) so a test can
 *   observe the condensation input without spending.
 * @returns {Promise<string>} The generated brief
 */
export async function initAuditBrief({ condense = _llmCondense } = {}) {
  const content = _getClaudeMd();
  if (!content) {
    _auditBriefCache = '(No project instruction file found — checked CLAUDE.md, Agents.md, .github/copilot-instructions.md)';
    return _auditBriefCache;
  }
  const label = _instructionLabel();

  // Phase A: deterministic regex facts
  const regexFacts = _extractRegexFacts(content);

  // Phase B: LLM condensation over a by-section condensation of the file
  const llmInput = condenseBySection(content, BRIEF_LLM_INPUT_CHARS);
  const llmBrief = await condense(llmInput.text);

  let coverageLine;
  if (llmBrief) {
    // The line describes what the MODEL WAS GIVEN, not what its summary kept.
    coverageLine = formatSectionCoverage(llmInput.coverage, `${label} → LLM brief input`);
    // Merge: regex facts (trusted) + LLM brief (flexible)
    _auditBriefCache = regexFacts
      ? `## Project Facts (verified)\n${regexFacts}\n\n## Audit Guidelines\n${llmBrief}`
      : `## Audit Guidelines\n${llmBrief}`;
  } else if (regexFacts && regexFacts.length > 200) {
    // Regex-only: good enough for repos with standard structure
    process.stderr.write(`  [brief] No LLM available — using regex-only brief\n`);
    const raw = condenseBySection(content, BRIEF_REGEX_FALLBACK_CHARS);
    coverageLine = formatSectionCoverage(raw.coverage, label);
    _auditBriefCache = `## Project Facts\n${regexFacts}\n\n## Raw Context\n${raw.text}`;
  } else {
    // Last resort: raw context, condensed by section like every other path
    process.stderr.write(`  [brief] No LLM, minimal regex — falling back to raw context\n`);
    const raw = condenseBySection(content, BRIEF_RAW_FALLBACK_CHARS);
    coverageLine = formatSectionCoverage(raw.coverage, label);
    _auditBriefCache = raw.text;
  }
  process.stderr.write(`  [brief] ${coverageLine}\n`);
  _auditBriefCache += `\n\n> ${coverageLine}`;

  process.stderr.write(`  [brief] Final brief: ${_auditBriefCache.length} chars (~${Math.ceil(_auditBriefCache.length / 4)} tokens)\n`);
  return _auditBriefCache;
}

/**
 * Get project context for a specific audit pass.
 * Returns cached brief + pass-specific addendum.
 * Must call initAuditBrief() before first use.
 * @param {string} passName
 * @returns {string}
 */
export function readProjectContextForPass(passName) {
  const brief = _auditBriefCache;
  if (!brief) {
    const content = _getClaudeMd();
    return content ? _rawContext(content, PASS_CONTEXT_FALLBACK_CHARS) : '(No project instruction file found — checked CLAUDE.md, Agents.md, .github/copilot-instructions.md)';
  }
  if (brief.startsWith('(No CLAUDE.md')) return brief;

  let result = brief;

  const addendum = _getPassAddendum(passName);
  if (addendum) result += `\n\n### Pass-Specific Context\n${addendum}`;

  // Inject known false-positive allowlist so auditors don't re-raise them
  const fpBlock = loadKnownFpContext(passName);
  if (fpBlock) result += `\n\n${fpBlock}`;

  return result;
}

// ── Known False Positives ─────────────────────────────────────────────────

const KNOWN_FP_PATH = '.audit/known-fp.json';
let _knownFpCache = null;

/**
 * Load per-repo known false-positive allowlist from .audit/known-fp.json.
 * Returns a context block for injection into audit prompts.
 *
 * File format:
 * ```json
 * [
 *   { "pattern": "No Zod/schema validation", "refutation": "package.json has zod@^4", "pass": "any" },
 *   { "pattern": "Missing type annotations", "refutation": "Project uses JSDoc, not TS", "pass": "backend" }
 * ]
 * ```
 *
 * @param {string} [passName] - Filter by pass (entries with pass="any" always included)
 * @returns {string|null} Formatted context block, or null if no entries
 */
export function loadKnownFpContext(passName = null) {
  if (_knownFpCache === null) {
    try {
      if (fs.existsSync(KNOWN_FP_PATH)) {
        _knownFpCache = JSON.parse(fs.readFileSync(KNOWN_FP_PATH, 'utf-8'));
        if (!Array.isArray(_knownFpCache)) _knownFpCache = [];
      } else {
        _knownFpCache = [];
      }
    } catch {
      _knownFpCache = [];
    }
  }

  if (_knownFpCache.length === 0) return null;

  const relevant = _knownFpCache.filter(e =>
    !e.pass || e.pass === 'any' || e.pass === passName
  );
  if (relevant.length === 0) return null;

  const lines = [
    '### Known False Positives (DO NOT re-raise)',
    '',
    'The following patterns have been verified as false positives in this repo.',
    'Do NOT raise findings matching these patterns:',
    '',
  ];
  for (const e of relevant) {
    lines.push(`- **${e.pattern}**: ${e.refutation}`);
  }

  return lines.join('\n');
}

/** Full project context for single-call modes (plan, rebuttal, review). */
export function readProjectContext() {
  if (_auditBriefCache) return _auditBriefCache;
  const content = _getClaudeMd();
  return content ? _rawContext(content, PROJECT_CONTEXT_FALLBACK_CHARS) : '(No project instruction file found — auditing without project context)';
}

/**
 * Extract plan sections relevant to a specific audit pass.
 * @param {string} planContent - Full plan text
 * @param {string} passName - structure|wiring|backend|frontend|sustainability
 * @returns {string}
 */
export function extractPlanForPass(planContent, passName) {
  const sectionPatterns = {
    structure: ['File.Level Plan', 'Architecture', 'Files', 'Structure'],
    wiring: ['API', 'Route', 'Endpoint', 'Contract', 'Wiring'],
    backend: ['Backend', 'Database', 'Service', 'Logic', 'Schema'],
    frontend: ['Frontend', 'UI', 'User Flow', 'Component', 'Layout', 'UX'],
    sustainability: ['Sustainability', 'Testing', 'Risk', 'Trade.off', 'Error']
  };

  const patterns = sectionPatterns[passName];
  if (!patterns) return planContent.length > 4000 ? planContent.slice(0, 4000) : planContent;

  const sections = [];
  for (const pat of patterns) {
    const regex = new RegExp(`(##+ .*${pat}[\\s\\S]*?)(?=\\n##+ |$)`, 'i');
    const match = planContent.match(regex);
    if (match) sections.push(match[1]);
  }

  if (sections.length > 0) {
    const combined = sections.join('\n\n');
    return combined.length > 4000 ? combined.slice(0, 4000) + '\n...[truncated]' : combined;
  }
  return planContent.length > 3000 ? planContent.slice(0, 3000) + '\n...[plan truncated]' : planContent;
}

/**
 * Build a compact audit history block from a history JSON file.
 * @param {string} historyPath - Path to history JSON file
 * @returns {string}
 */
export function buildHistoryContext(historyPath) {
  if (!historyPath) return '';
  const abs = path.resolve(historyPath);
  if (!fs.existsSync(abs)) {
    process.stderr.write(`  [history] File not found: ${abs} — proceeding without history\n`);
    return '';
  }

  let rounds;
  try {
    rounds = JSON.parse(fs.readFileSync(abs, 'utf-8'));
  } catch (err) {
    process.stderr.write(`  [history] Failed to parse: ${err.message}\n`);
    return '';
  }

  if (!Array.isArray(rounds) || rounds.length === 0) return '';

  const lines = ['## Prior Audit History (DO NOT re-raise resolved items)\n'];
  lines.push(`${rounds.length} prior round(s). Only raise GENUINELY NEW or UNFIXED findings.\n`);

  for (const round of rounds) {
    lines.push(`### Round ${round.round ?? '?'}`);
    const findings = round.findings ?? [];
    if (findings.length > 0) {
      lines.push(`Findings (${findings.length}):`);
      for (const f of findings) {
        const hash = f._hash ?? semanticId(f);
        lines.push(`  ${f.id} [${f.severity}] (hash:${hash}) ${(f.detail ?? f.category ?? '').slice(0, 120)}`);
      }
    }
    if (round.fixed_ids?.length) lines.push(`Fixed: ${round.fixed_ids.join(', ')}`);
    if (round.fixed_hashes?.length) lines.push(`Fixed hashes: ${round.fixed_hashes.join(', ')}`);
    if (round.dismissed_ids?.length) lines.push(`Dismissed: ${round.dismissed_ids.join(', ')}`);
    if (round.dismissed_hashes?.length) lines.push(`Dismissed hashes: ${round.dismissed_hashes.join(', ')}`);
    if (round.resolutions?.length) {
      for (const r of round.resolutions) lines.push(`  ${r.finding_id}: ${r.gpt_ruling} → ${r.final_severity}`);
    }
    lines.push('');
  }

  lines.push('IMPORTANT: Do NOT re-raise findings whose hash appears in Fixed or Dismissed lists above.');
  lines.push('Use semantic hashes (not human IDs) as the primary key for cross-round matching.\n');
  const block = lines.join('\n');
  process.stderr.write(`  [history] Loaded ${rounds.length} round(s), ${block.length} chars\n`);
  return block;
}
