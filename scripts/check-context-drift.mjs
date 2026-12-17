#!/usr/bin/env node
/**
 * @fileoverview Drift detector for AGENTS.md ↔ CLAUDE.md alignment.
 *
 * Enforces the canonical relationship: AGENTS.md is shared project context;
 * CLAUDE.md is a slim addendum that imports AGENTS.md and contains only
 * Claude-specific notes (allowlisted h2 headings).
 *
 * Rules:
 *   ctx/missing-import          HIGH    CLAUDE.md doesn't @import AGENTS.md
 *   ctx/slim-import-invalid     HIGH    The root CLAUDE.md uses the declared slim import, and the
 *                                       file or the pointer to AGENTS.md does not hold (or both
 *                                       imports are present)
 *   ctx/non-allowlist-heading   HIGH    CLAUDE.md h2 not in allowlist
 *   ctx/shared-section-drift    HIGH    Same h2 in both files, bodies differ
 *   ctx/oversized-claude-md     MEDIUM  CLAUDE.md exceeds maxClaudeMdLines
 *   ctx/oversized-agents-md     MEDIUM  AGENTS.md exceeds maxAgentsMdChars (sprawl
 *                                       cap — condense to stubs + docs/<topic>.md)
 *   ctx/agents-md-headroom      ADVISORY AGENTS.md is within 10% of the cap. Names
 *                                       the sections cheapest to condense. NEVER
 *                                       affects the exit code, --strict included.
 *
 * Exit codes:
 *   0  No findings
 *   1  HIGH findings (or any findings under --strict)
 *   2  MEDIUM findings only (without --strict)
 *
 * Config: optional `.claude-context-allowlist.json` at repo root:
 *   { "allowlist": [...], "maxClaudeMdLines": 100, "maxAgentsMdChars": 79000,
 *     "slimImport": { "path": "...", "sha256": "..." } }
 *
 * @module scripts/check-context-drift
 */

import './lib/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { scanInstructionFiles } from './lib/claudemd/file-scanner.mjs';
import { toSarif } from './lib/claudemd/sarif-formatter.mjs';
import { makeFenceTracker } from './lib/markdown-fence-tracker.mjs';
import {
  readContextConfig, DEFAULT_MAX_AGENTS_MD_CHARS, DEFAULT_MAX_KERNEL_BYTES, agentsMdCharCount, kernelByteOffset, findKernelMarker,
} from './lib/claudemd/context-size.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { readClassifiedFile } from './lib/path-validation.mjs';
import { canonicalizeEol } from './lib/file-io.mjs';

// Config schema + the AGENTS.md cap live in lib/claudemd/context-size.mjs (shared with the dashboard).

// ── Defaults ────────────────────────────────────────────────────────────────

const DEFAULT_ALLOWLIST = [
  'Claude Code-only Notes',
  'Claude-only Notes',
  'Slash Commands',
  'Hooks',
  'Local Overrides',
  'Memory',
  'Memory & the `#`-key',
];

const DEFAULT_MAX_CLAUDE_MD_LINES = 80;


// ── Config loader ───────────────────────────────────────────────────────────

/**
 * Load + validate the optional `.claude-context-allowlist.json` config.
 * In strict mode, throws on validation errors so CI fails fast. In non-strict
 * mode, warns and falls back to defaults so local exploration is forgiving.
 */
function loadConfig(repoRoot, { strict = false } = {}) {
  const defaults = {
    allowlist: DEFAULT_ALLOWLIST,
    maxClaudeMdLines: DEFAULT_MAX_CLAUDE_MD_LINES,
    maxAgentsMdChars: DEFAULT_MAX_AGENTS_MD_CHARS,
    maxKernelBytes: DEFAULT_MAX_KERNEL_BYTES,
    kernelHeadings: [],
  };
  const cfg = readContextConfig(repoRoot);
  if (!cfg.present) return defaults;
  const problem = cfg.problem;

  if (problem?.kind === 'parse') {
    if (strict) throw new Error(problem.message);
    process.stderr.write(`[check-context-drift] WARN: ${problem.message} — using defaults\n`);
    return defaults;
  }
  if (problem?.kind === 'invalid') {
    if (strict) throw new Error(problem.message);
    process.stderr.write(`[check-context-drift] WARN: ${problem.message}\n  using defaults\n`);
    return defaults;
  }
  if (problem?.kind === 'retired') {
    if (strict) throw new Error(problem.message);
    process.stderr.write(`[check-context-drift] WARN: ${problem.message}\n`);
  }

  return {
    allowlist: cfg.data.allowlist ?? DEFAULT_ALLOWLIST,
    maxClaudeMdLines: cfg.data.maxClaudeMdLines ?? DEFAULT_MAX_CLAUDE_MD_LINES,
    maxAgentsMdChars: cfg.data.maxAgentsMdChars ?? DEFAULT_MAX_AGENTS_MD_CHARS,
    maxKernelBytes: cfg.data.maxKernelBytes ?? DEFAULT_MAX_KERNEL_BYTES,
    kernelHeadings: cfg.data.kernelHeadings ?? [],
    slimImport: cfg.data.slimImport ?? null,
  };
}

// ── Markdown parsing ────────────────────────────────────────────────────────

/**
 * Track whether the current line is inside a fenced code block, following
 * CommonMark rules: opening fence is N>=3 backticks or tildes; closing
 * fence must use the SAME character AND have length >= the opening fence.
 * This means a block opened with ```` (4 backticks) is not closed by ```
 * (3 backticks) — the latter is treated as content inside the block.
 *
 * Returns an updater that takes a line and returns whether that line is
 * either inside a fence or is a fence delimiter (i.e. not a heading).
 */

/**
 * Extract h2 sections from markdown content. Fence-aware: skips heading
 * detection inside fenced code blocks (``` or ~~~) so that markdown
 * containing example headings doesn't confuse the parser.
 * @param {string} content
 * @returns {Array<{heading: string, body: string[], line: number}>}
 */
export function extractH2Sections(content) {
  const lines = content.split('\n');
  const sections = [];
  const isFenced = makeFenceTracker();
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isFenced(line)) {
      if (current) current.body.push(line);
      continue;
    }
    const m = /^## (.+?)\s*$/.exec(line);
    if (m) {
      if (current) sections.push(current);
      current = { heading: m[1].trim(), body: [], line: i + 1 };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) sections.push(current);
  return sections;
}

/**
 * Whitespace-tolerant body comparison: collapses runs of whitespace and
 * drops empty lines before comparing.
 */
export function bodiesEqual(a, b) {
  const norm = lines => lines.map(l => l.replaceAll(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  return norm(a) === norm(b);
}

/**
 * Check if CLAUDE.md imports AGENTS.md within the first 30 lines (covers
 * comment-led intros). Accepts `@./AGENTS.md`, `@AGENTS.md`, `@/AGENTS.md`.
 */
export function hasAgentsImport(content) {
  const lines = content.split('\n').slice(0, 30);
  return lines.some(line => /^\s*@\.?\/?AGENTS\.md\b/.test(line));
}

// ── Declared slim import ─────────────────────────────────────────────────────

// An HTML comment (closed or not) or a code span of any delimiter length, whichever starts first.
const COMMENT_OR_CODE = /<!--[\s\S]*?(?:-->|$)|(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;

/** Comments (and, on request, code spans) blanked, line breaks kept: a line number still means the line in the file. */
function mask(content, { code }) {
  return content.replace(COMMENT_OR_CODE, (m) => (m.startsWith('<!--') || code ? m.replace(/[^\n]/g, '') : m));
}

/** The text an `@import` can act from: fenced blocks, HTML comments and code spans blanked, line for line. */
function importableText(content) {
  const isFenced = makeFenceTracker();
  return mask(content.split('\n').map((l) => (isFenced(l) ? '' : l)).join('\n'), { code: true });
}

/**
 * How the root CLAUDE.md relates to the declared slim import.
 * @returns {{used: false}|{used: true, problem: string|null}} `used` is false when the slim file is
 *   not imported at all, or only away from the top: the ordinary AGENTS.md rule then decides.
 */
function checkSlimImport(repoRoot, claudeContent, slim) {
  const rel = slim.path.replace(/^\.\//, '');
  const escaped = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const text = importableText(claudeContent);
  if (!new RegExp(`(?:^|\\s)@(?:\\./)?${escaped}(?=\\s|$)`, 'm').test(text)) return { used: false };
  if (/(?:^|\s)@\.?\/?AGENTS\.md\b/m.test(text)) {
    return { used: true, problem: `CLAUDE.md imports both AGENTS.md and ${rel}; keep exactly one` };
  }
  const ownLine = new RegExp(`^\\s*@(?:\\./)?${escaped}\\s*$`);
  if (!text.split('\n').slice(0, 30).some((l) => ownLine.test(l))) return { used: false };
  const read = readClassifiedFile({ repoRoot, candidate: rel });
  if (!read.ok) return { used: true, problem: `the declared slim import ${rel} cannot be used (${read.reason})` };
  const hash = crypto.createHash('sha256').update(canonicalizeEol(Buffer.from(read.content, 'utf8'))).digest('hex');
  if (hash !== slim.sha256) {
    return { used: true, problem: `${rel} does not match the hash declared in .claude-context-allowlist.json (now ${hash})` };
  }
  if (!mask(claudeContent, { code: false }).includes('AGENTS.md')) {
    return { used: true, problem: 'CLAUDE.md uses the slim import but never names AGENTS.md, where the full rules are' };
  }
  return { used: true, problem: null };
}

// ── Check rules ─────────────────────────────────────────────────────────────

function checkPair(agentsPath, claudePath, agentsContent, claudeContent, config, repoRoot, isRoot) {
  const findings = [];
  const claudeLines = claudeContent.split('\n');

  // Check 1: import. Only the repo-root CLAUDE.md may use the declared slim file instead.
  const slim = isRoot && config.slimImport ? checkSlimImport(repoRoot, claudeContent, config.slimImport) : { used: false };
  if (slim.problem) {
    findings.push({
      ruleId: 'ctx/slim-import-invalid',
      severity: 'error',
      file: claudePath,
      line: 1,
      message: `${slim.problem}.`,
      semanticId: hashId(claudePath, 'slim-import-invalid'),
    });
  } else if (!slim.used && !hasAgentsImport(claudeContent)) {
    findings.push({
      ruleId: 'ctx/missing-import',
      severity: 'error',
      file: claudePath,
      line: 1,
      message: 'CLAUDE.md must contain @./AGENTS.md (or @AGENTS.md) within the first 30 lines. ' +
               'Without the import, Claude reads only the slim addendum and misses shared context.',
      semanticId: hashId(claudePath, 'missing-import'),
    });
  }

  // Check 2: allowlist
  const claudeSections = extractH2Sections(claudeContent);
  for (const section of claudeSections) {
    if (!config.allowlist.includes(section.heading)) {
      findings.push({
        ruleId: 'ctx/non-allowlist-heading',
        severity: 'error',
        file: claudePath,
        line: section.line,
        message: `CLAUDE.md has h2 heading "${section.heading}" which is not in the Claude-only allowlist. ` +
                 'Move shared content to AGENTS.md, or add this heading to .claude-context-allowlist.json.',
        semanticId: hashId(claudePath, `non-allowlist:${section.heading}`),
      });
    }
  }

  // Check 3: size
  if (claudeLines.length > config.maxClaudeMdLines) {
    findings.push({
      ruleId: 'ctx/oversized-claude-md',
      severity: 'warn',
      file: claudePath,
      line: claudeLines.length,
      message: `CLAUDE.md is ${claudeLines.length} lines, exceeding the ${config.maxClaudeMdLines}-line cap for Claude-only addenda. ` +
               'Move shared content to AGENTS.md.',
      semanticId: hashId(claudePath, 'oversized'),
    });
  }

  // Check 4: shared-section drift
  const agentsSections = extractH2Sections(agentsContent);
  const agentsByHeading = new Map(agentsSections.map(s => [s.heading, s]));
  for (const claudeSection of claudeSections) {
    const agentsSection = agentsByHeading.get(claudeSection.heading);
    if (agentsSection && !bodiesEqual(claudeSection.body, agentsSection.body)) {
      findings.push({
        ruleId: 'ctx/shared-section-drift',
        severity: 'error',
        file: claudePath,
        line: claudeSection.line,
        message: `CLAUDE.md and AGENTS.md both contain "## ${claudeSection.heading}" but bodies differ. ` +
                 'Pick a canonical home (AGENTS.md preferred for shared content) and remove the duplicate.',
        semanticId: hashId(claudePath, `drift:${claudeSection.heading}`),
      });
    }
  }

  return findings;
}

/**
 * Check 5: AGENTS.md size — the canonical shared file is loaded every session
 * by every agent that reads it; sprawl is a per-session cost and long
 * dossier-grade files degrade LLM recall of the invariants buried in them.
 * Runs for ANY AGENTS.md (paired with a CLAUDE.md or standalone) — a repo
 * without the thin-addendum split still pays the sprawl cost. The remedy is
 * the progressive-disclosure pattern AGENTS.md's own preamble mandates: keep
 * the invariant + a what/when/pointer stub, move operational depth to
 * docs/<topic>.md.
 */
function checkAgentsSize(agentsPath, agentsContent, config) {
  const agentsLines = agentsContent.split('\n');
  // The measured quantity is characters; the line number is carried only so the
  // finding can anchor to the end of the file in an editor.
  const total = agentsMdCharCount(agentsContent);
  const lineCount = agentsLines.length;
  const cap = config.maxAgentsMdChars;

  if (total > cap) {
    return [{
      ruleId: 'ctx/oversized-agents-md',
      severity: 'warn',
      file: agentsPath,
      line: lineCount,
      message: `AGENTS.md is ${total} characters (${lineCount} lines), exceeding the ${cap}-character sprawl cap. ` +
               'Condense dossier-grade sections to what-it-is/when-you-need-it/pointer stubs and move the operational depth to docs/<topic>.md ' +
               '(the progressive-disclosure pattern in AGENTS.md\'s own preamble). Raise maxAgentsMdChars in .claude-context-allowlist.json only for a deliberate, justified exception.' +
               formatCandidates(agentsLines),
      semanticId: hashId(agentsPath, 'oversized-agents'),
    }];
  }

  // Approaching the cap. Advisory ONLY — never affects the exit code, in either
  // mode. Fires here rather than at the cap because at the cap the cheap move is
  // to shave words off whatever you are adding, which keeps the file at its
  // limit forever; naming the condensable sections while there is still headroom
  // is what makes "move a dossier to docs/" the easier option.
  if (total >= Math.floor(cap * AGENTS_MD_ADVISORY_RATIO)) {
    const candidates = formatCandidates(agentsLines);
    if (!candidates) return [];
    return [{
      ruleId: 'ctx/agents-md-headroom',
      severity: 'info',
      file: agentsPath,
      line: lineCount,
      message: `AGENTS.md is ${total}/${cap} characters (${cap - total} left). Not a failure — but the next invariant ` +
               'will not fit, and shaving words to squeeze under the cap is how a file stays permanently full.' + candidates,
      semanticId: hashId(agentsPath, 'agents-headroom'),
    }];
  }
  return [];
}

/**
 * Start offset of the section whose H2 line equals `heading`, and of the next H2 (-1 at end of file). Only real
 * headings count: a line inside a fenced code block or an HTML comment is an example, not a section.
 * @returns {{start: number, next: number}|null}
 */
function sectionOffsets(content, heading) {
  const isFenced = makeFenceTracker();
  let inComment = false;
  let pos = 0;
  let start = -1;
  for (const line of content.split('\n')) {
    const fenced = isFenced(line);
    const wasInComment = inComment;
    if (!fenced) {
      if (!inComment && line.includes('<!--') && !line.includes('-->')) inComment = true;
      else if (inComment && line.includes('-->')) inComment = false;
    }
    if (!fenced && !wasInComment && /^## /.test(line)) {
      if (start !== -1) return { start, next: pos };
      if (line.trim() === heading.trim()) start = pos;
    }
    pos += line.length + 1;
  }
  return start === -1 ? null : { start, next: -1 };
}

/**
 * The kernel budget: hosts that truncate AGENTS.md (Codex 32 KiB, Devin 16 KiB) read the file head.
 * Everything before the kernel-end marker must fit the byte budget, and every heading in the
 * configured `kernelHeadings` list must start before the marker, so the rules whose loss is a
 * safety failure reach those hosts. No marker and no list: advisory only (info), because a
 * consumer that has not adopted the marker is not broken, just unmeasured.
 */
function checkAgentsKernel(agentsPath, agentsContent, config) {
  const budget = config.maxKernelBytes;
  const offset = kernelByteOffset(agentsContent);
  const headings = config.kernelHeadings ?? [];
  const findings = [];
  if (offset === null) {
    if (headings.length > 0) {
      findings.push({
        ruleId: 'ctx/agents-md-kernel-missing-heading', severity: 'warn', file: agentsPath, line: 1,
        message: 'AGENTS.md has no <!-- agents-md:kernel-end --> marker but kernelHeadings is configured. ' +
                 'Without the marker nothing proves those sections sit inside the budget a truncating host reads.',
        semanticId: hashId(agentsPath, 'kernel-no-marker'),
      });
    } else {
      const bytes = Buffer.byteLength(agentsContent, 'utf8');
      if (bytes > budget) {
        findings.push({
          ruleId: 'ctx/agents-md-kernel-unmarked', severity: 'info', file: agentsPath, line: 1,
          message: `AGENTS.md is ${bytes} bytes and has no kernel-end marker. A host that reads only ${budget} bytes (Codex default 32 KiB) ` +
                   'drops the tail silently. Put the rules that must always be read first and add <!-- agents-md:kernel-end --> after them.',
          semanticId: hashId(agentsPath, 'kernel-unmarked'),
        });
      }
    }
    return findings;
  }
  const markerChar = findKernelMarker(agentsContent).charIndex;
  const markerLine = agentsContent.slice(0, markerChar).split('\n').length;
  if (offset > budget) {
    findings.push({
      ruleId: 'ctx/agents-md-kernel-over-budget', severity: 'warn', file: agentsPath, line: markerLine,
      message: `The kernel (everything before the kernel-end marker) is ${offset} bytes, over the ${budget}-byte budget a truncating host reads. ` +
               'Move detail after the marker or into docs/, or shorten the kernel; raise maxKernelBytes only if the host budget was raised.',
      semanticId: hashId(agentsPath, 'kernel-over'),
    });
  }
  for (const h of headings) {
    const sec = sectionOffsets(agentsContent, h);
    const idx = sec ? sec.start : -1;
    // The section must END above the marker too: a heading kept above it with its rules below is the failure this
    // check exists for. Only blank lines and HTML comments may sit between the marker and the next H2.
    let split = false;
    if (sec && sec.start < markerChar && (sec.next === -1 || sec.next > markerChar)) {
      const after = agentsContent.slice(markerChar, sec.next === -1 ? undefined : sec.next);
      split = after.replace(/<!--[\s\S]*?-->/g, '').trim() !== '';
    }
    if (idx === -1 || idx >= markerChar || split) {
      findings.push({
        ruleId: 'ctx/agents-md-kernel-missing-heading', severity: 'warn', file: agentsPath, line: markerLine,
        message: `kernelHeadings lists "${h}", which is ${idx === -1 ? 'not a heading of AGENTS.md' : idx >= markerChar ? 'after the kernel-end marker' : 'split by the kernel-end marker (its rules are below it)'}. ` +
                 'Rename it in kernelHeadings together with the heading, or move the section above the marker.',
        semanticId: hashId(agentsPath, 'kernel-heading:' + h),
      });
    }
  }
  return findings;
}

/** A section is condensable when it is large AND its depth already has a home. */
const AGENTS_MD_ADVISORY_RATIO = 0.9;
// A section worth suggesting. Scaled from the previous 30-line floor at this
// file's measured ~76 chars/line, so the same sections qualify — the change is
// the unit, not the policy.
const CONDENSE_MIN_CHARS = 2300;
const DOCS_POINTER = /docs\/[A-Za-z0-9._/-]+\.md/;

/**
 * Rank H2 sections by "cheapest to condense with least loss": big, and already
 * carrying a docs/ pointer, so the depth is duplicated rather than resident.
 * A section with no pointer may still be condensable, but moving it means
 * WRITING the doc — a different-sized job, so it is not suggested here.
 *
 * @param {string[]} lines - AGENTS.md split by newline
 * @returns {string} formatted suffix (empty when nothing qualifies)
 */
function formatCandidates(lines) {
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (current) sections.push(current);
      current = { title: line.slice(3).trim(), chars: 0, hasPointer: false };
    }
    if (!current) continue;
    // +1 for the newline the split removed, so section sizes sum to the file
    // size the cap is measured against.
    current.chars += line.length + 1;
    if (DOCS_POINTER.test(line)) current.hasPointer = true;
  }
  if (current) sections.push(current);

  const condensable = sections.filter(s => s.chars >= CONDENSE_MIN_CHARS && s.hasPointer);
  const ranked = [...condensable].sort((a, b) => b.chars - a.chars).slice(0, 5);
  if (ranked.length === 0) return '';

  const reclaimable = condensable.reduce((n, s) => n + s.chars, 0);

  return `\n  Condense first — large AND already pointing at docs/ (so the depth is duplicated, not resident); ` +
         `${reclaimable} chars sit in sections of this shape:\n` +
         ranked.map(s => `    ${String(s.chars).padStart(6)} chars  ## ${s.title}`).join('\n');
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function hashId(file, key) {
  return crypto.createHash('sha256').update(`${file}|${key}`).digest('hex').slice(0, 16);
}

/**
 * Group instruction files by directory and pair AGENTS.md ↔ CLAUDE.md
 * within the same directory.
 */
export function findPairs(files) {
  const byDir = new Map();
  for (const f of files) {
    const baseName = path.basename(f.path);
    if (baseName !== 'AGENTS.md' && baseName !== 'CLAUDE.md') continue;
    const dir = path.dirname(f.path) || '.';
    if (!byDir.has(dir)) byDir.set(dir, {});
    byDir.get(dir)[baseName] = f;
  }
  const pairs = [];
  for (const [dir, entry] of byDir.entries()) {
    pairs.push({
      dir,
      agents: entry['AGENTS.md'] || null,
      claude: entry['CLAUDE.md'] || null,
    });
  }
  return pairs;
}

/**
 * Run all drift checks. Exposed for testing.
 * @param {string} repoRoot
 * @param {{strict?: boolean}} [opts] - In strict mode, config validation
 *   errors throw rather than warn.
 * @returns {{findings: Array}} report
 */
export function runDriftCheck(repoRoot, opts = {}) {
  const config = loadConfig(repoRoot, { strict: !!opts.strict });
  const { files } = scanInstructionFiles(repoRoot);
  const pairs = findPairs(files);

  const findings = [];
  for (const pair of pairs) {
    if (pair.agents && pair.claude) {
      findings.push(...checkPair(
        pair.agents.path, pair.claude.path,
        pair.agents.content, pair.claude.content,
        config, repoRoot, pair.dir === '.',
      ));
    }
    // AGENTS.md size sprawl is checked whether or not a CLAUDE.md pair
    // exists — a single-file repo pays the same per-session context cost.
    if (pair.agents) {
      findings.push(...checkAgentsSize(pair.agents.path, pair.agents.content, config));
      findings.push(...checkAgentsKernel(pair.agents.path, pair.agents.content, config));
    }
    // A CLAUDE.md alone has no drift to detect — single-file repo is fine.
  }
  return { findings };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { format: 'text', strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') args.repo = argv[++i];
    else if (a === '--format') args.format = argv[++i];
    else if (a === '--strict') args.strict = true;
    else if (a === '--help' || a === '-h') { showHelp(); process.exit(0); }
    else { process.stderr.write(`Unknown arg: ${a}\n`); process.exit(2); }
  }
  if (!['text', 'json', 'sarif'].includes(args.format)) {
    process.stderr.write(`Invalid --format: ${args.format} (expected text|json|sarif)\n`);
    process.exit(2);
  }
  return args;
}

function showHelp() {
  process.stdout.write(`Usage: node scripts/check-context-drift.mjs [options]

Detects drift between AGENTS.md and CLAUDE.md within a repo. Enforces:
  - CLAUDE.md imports AGENTS.md (@./AGENTS.md)
  - CLAUDE.md h2 headings only from Claude-only allowlist
  - CLAUDE.md size cap (default 80 lines)
  - Shared section bodies match between AGENTS.md and CLAUDE.md
  - AGENTS.md sprawl cap (default 79000 chars) — condense dossier sections
    to stubs + docs/<topic>.md per the progressive-disclosure pattern

Options:
  --repo <path>      Repo root (default: cwd)
  --format <fmt>     text (default) | json | sarif
  --strict           Exit non-zero on MEDIUM findings too
  -h, --help         Show this help

Config: .claude-context-allowlist.json (optional) at repo root:
  { "allowlist": ["Custom Heading", ...], "maxClaudeMdLines": 100, "maxAgentsMdChars": 79000 }
`);
}

function emitOutput(findings, format) {
  if (format === 'json') {
    process.stdout.write(JSON.stringify({ findings }, null, 2) + '\n');
    return;
  }
  if (format === 'sarif') {
    process.stdout.write(JSON.stringify(toSarif({ findings }), null, 2) + '\n');
    return;
  }
  if (findings.length === 0) {
    process.stdout.write('OK  No context drift detected.\n');
    return;
  }
  const high = findings.filter(f => f.severity === 'error');
  const med = findings.filter(f => f.severity === 'warn');
  const info = findings.filter(f => f.severity === 'info');
  // An info-only run is a clean run that has something to say. Say it without
  // dressing it as a report, or the next reader learns to ignore the header.
  if (high.length === 0 && med.length === 0) {
    process.stdout.write('OK  No context drift detected.\n');
  } else {
    process.stdout.write('Context drift report\n');
    process.stdout.write('====================\n');
    process.stdout.write(`HIGH: ${high.length}  MEDIUM: ${med.length}\n\n`);
  }
  for (const f of findings) {
    if (f.severity === 'info') continue;
    const sev = f.severity === 'error' ? 'HIGH' : 'MEDIUM';
    process.stdout.write(`[${sev}] ${f.ruleId} — ${f.file}:${f.line ?? '?'}\n`);
    process.stdout.write(`  ${f.message}\n\n`);
  }
  for (const f of info) {
    process.stdout.write(`[ADVISORY] ${f.ruleId} — ${f.file}:${f.line ?? '?'}\n`);
    process.stdout.write(`  ${f.message}\n\n`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(args.repo || '.');
  const report = runDriftCheck(repoRoot, { strict: args.strict });
  emitOutput(report.findings, args.format);

  const high = report.findings.filter(f => f.severity === 'error').length;
  const med = report.findings.filter(f => f.severity === 'warn').length;
  if (high > 0) process.exit(1);
  if (med > 0) process.exit(args.strict ? 1 : 2);
  process.exit(0);
}

// Run only when invoked as a script (canonical-path match: lib/cli-entry.mjs).
const invokedDirectly = isInvokedAsScript(import.meta.url);

if (invokedDirectly) {
  main().catch(err => {
    process.stderr.write(`Error: ${err.message}\n${err.stack}\n`);
    process.exit(99);
  });
}
