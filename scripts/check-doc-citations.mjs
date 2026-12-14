#!/usr/bin/env node
/**
 * @fileoverview Re-resolve every pinned `path:line (sha)` citation in a
 * document and report which ones have decayed.
 *
 * REPORT-ONLY, and deliberately NOT wired into `npm run check`. No current
 * requirement gates it, and a repo-wide line-drift gate over a corpus that is
 * mostly unpinned would be pure noise — noisy gates get bypassed, which is how
 * the stale refs in `check-docs-refs.mjs`'s own baseline accumulated. Verdicts
 * therefore do not fail the run; a SCANNER failure does.
 *
 * Writes NOTHING. There is no `--out` on purpose: the repo's `--out` convention
 * exists for large LLM result artifacts, this report is small, and `--format
 * json` with a shell redirect covers it. Keeping "writes nothing" true is worth
 * more than the flag.
 *
 * Reference liveness (docs/reference/reference-integrity.md §Reference liveness): repo paths,
 * `npm run` aliases and memory-index links that no longer resolve.
 *   --kinds pin,path,npm   which references to check (default: pin, the behaviour above)
 *   --agent-context        scan AGENTS.md, CLAUDE.md and the path-rule files
 *   --memory               scan the harness memory dir (local only; absent = unmeasured, exit 1)
 *   --gating               exit 1 on a stale, unresolvable or unmeasured reference
 *
 * Usage:
 *   node scripts/check-doc-citations.mjs <doc> [<doc>...]
 *   node scripts/check-doc-citations.mjs <doc> --format json
 *   node scripts/check-doc-citations.mjs <doc> --require-citations
 *   node scripts/check-doc-citations.mjs <doc> --repo-root <dir>
 *
 * Exit codes:
 *   0  scan completed (verdicts do not fail — report-only)
 *   1  scanner failure, OR --require-citations and nothing was parsed
 *   2  bad CLI input
 *
 * Contract: `docs/audit/shared-references/verification-discipline.md` §1.
 *
 * @module scripts/check-doc-citations
 */
import fs from 'node:fs';
import path from 'node:path';
import { assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { LIMITS, scanDocuments } from './lib/doc-citations.mjs';
import { REFERENCE_KINDS, gatedCount, scanReferences } from './lib/doc-ref-liveness.mjs';
import { readContextInputs, readMemoryInputs } from './lib/doc-ref-inputs.mjs';
import { resolveMainRoot } from './lib/pinned-worktree/paths.mjs';

const G = '\x1b[32m', Y = '\x1b[33m', R = '\x1b[31m', X = '\x1b[0m', B = '\x1b[1m', D = '\x1b[2m';

const KNOWN_FLAGS = [
  '--format', '--require-citations', '--repo-root', '--selfcheck-relocation',
  '--kinds', '--agent-context', '--memory', '--gating',
];
const VALUE_FLAGS = ['--format', '--repo-root', '--kinds'];

const VERDICT_COLOUR = { ok: G, moved: Y, drifted: R, unresolvable: R };

/** Named documents, bounded the same way as the other two input sets. */
function readDocumentInputs(docs) {
  const inputs = [];
  const inputErrors = [];
  docs.forEach((d, i) => {
    if (i >= LIMITS.documentsPerRun) inputErrors.push({ label: d, reason: 'document-budget' });
    else if (fs.statSync(d).size > LIMITS.documentBytes) inputErrors.push({ label: d, reason: 'document-too-large' });
    else inputs.push({ label: d, text: fs.readFileSync(d, 'utf8') });
  });
  return { inputs, inputErrors };
}

/** `--memory`, `--agent-context` or `--kinds`: the liveness scan. Sets the exit code, never exits. */
async function runLiveness({ docs, repoRoot, asJson, gating, memory, agentContext, kinds, requireCitations }) {
  const fail = (message) => { process.stderr.write(`${R}${message}${X}\n`); process.exitCode = 1; };
  let inputs;
  let inputErrors = [];
  let memoryEntries = null;
  if (memory) {
    const { resolveHarnessMemoryDir } = await import('./lib/memory-paths.mjs');
    let mainRoot = repoRoot;
    try { mainRoot = resolveMainRoot(repoRoot); } catch { /* not a git checkout: key memory to the given root */ }
    const { dir, exists } = resolveHarnessMemoryDir({ repoRoot: mainRoot });
    const read = exists ? readMemoryInputs(dir) : null;
    // The path is private and never printed.
    if (!read) return fail('unmeasured: memory dir not found or unreadable');
    ({ inputs, inputErrors, entries: memoryEntries } = read);
  } else if (agentContext) {
    ({ inputs, inputErrors } = readContextInputs(repoRoot));
  } else {
    ({ inputs, inputErrors } = readDocumentInputs(docs));
  }

  const { summary, findings } = scanReferences(inputs, { repoRoot, kinds, memoryEntries, inputErrors });
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ summary, findings }, null, 2)}\n`);
  } else {
    for (const f of findings) {
      const c = VERDICT_COLOUR[f.verdict] ?? Y;
      const where = f.docLine ? `:${f.docLine}` : '';
      const detail = f.newPath ? `now ${f.newPath}` : f.movedTo ? `now at line ${f.movedTo}` : (f.reason ?? '');
      process.stdout.write(`  ${c}${f.verdict.toUpperCase()}${X} ${f.document}${where}  ${D}${f.ref ?? ''} ${detail}${X}\n`);
    }
    const p = summary.parsed;
    process.stdout.write(
      `\n${B}check-doc-citations:${X} ${summary.documentsScanned} doc(s), `
      + `${p.path} path, ${p.npm} npm, ${p['index-link']} index-link, ${p.pin} pin — `
      + `${summary.stale} stale, ${summary.ignored} ignored, ${summary.unresolvable} unresolvable\n`,
    );
    if (!summary.complete) {
      process.stdout.write(`${R}INCOMPLETE (${summary.incomplete.join(', ')}) — this scan did not check everything.${X}\n`);
    }
  }

  const measured = gatedCount(summary);
  if ((memory || agentContext || gating) && kinds.some((k) => k !== 'pin') && measured === 0) {
    return fail('unmeasured: 0 gated references parsed. A clean report over zero references is not a pass.');
  }
  if (requireCitations && summary.parsed.pin === 0) return fail('--require-citations: parsed 0 pinned citations.');
  // Report-only covers stale references, never a scan that did not check everything.
  if (!summary.complete || (gating && summary.stale > 0)) {
    process.stderr.write(`${R}stale or unchecked reference(s): fix the reference in the file named above.${X}\n`);
    process.exitCode = 1;
  }
}

async function main() {
  // Relocation smoke: proves this file's imports survive being synced into a
  // consumer's `scripts/.claude-skills/`. Answered before anything else.
  if (process.argv.includes('--selfcheck-relocation')) {
    console.log('OK');
    process.exit(0);
  }

  assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'check-doc-citations' });

  const argv = process.argv.slice(2);
  const flagValue = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? null : argv[i + 1];
  };
  const asJson = flagValue('--format') === 'json';
  const requireCitations = argv.includes('--require-citations');
  const repoRoot = path.resolve(flagValue('--repo-root') ?? process.cwd());

  const docs = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]));
  const memory = argv.includes('--memory');
  const agentContext = argv.includes('--agent-context');
  const gating = argv.includes('--gating');
  const kindsArg = flagValue('--kinds');
  const kinds = kindsArg
    ? kindsArg.split(',').map((k) => k.trim())
    : (memory || agentContext || gating ? REFERENCE_KINDS.filter((k) => memory || k !== 'index-link') : ['pin']);
  const badKind = kinds.find((k) => !REFERENCE_KINDS.includes(k));
  if (badKind !== undefined || (argv.includes('--kinds') && !kindsArg)) {
    process.stderr.write(`${R}--kinds takes a comma list of ${REFERENCE_KINDS.join('|')}${X}\n`);
    process.exit(2);
  }
  if ((memory && agentContext) || ((memory || agentContext) && docs.length > 0)) {
    process.stderr.write(`${R}--memory and --agent-context take no documents and not each other${X}\n`);
    process.exit(2);
  }
  if (gating && !kinds.some((k) => k !== 'pin')) {
    process.stderr.write(`${R}--gating needs a gated kind (path, npm): pins never gate${X}\n`);
    process.exit(2);
  }
  if (!memory && kinds.includes('index-link')) {
    process.stderr.write(`${R}--kinds index-link needs --memory${X}\n`);
    process.exit(2);
  }
  const liveness = memory || agentContext || gating || kindsArg !== null;

  if (docs.length === 0 && !memory && !agentContext) {
    process.stderr.write(`${R}no documents given${X}\n`);
    process.stderr.write('usage: node scripts/check-doc-citations.mjs <doc> [<doc>...]\n');
    process.exit(2);
  }
  for (const d of docs) {
    if (!fs.existsSync(d)) {
      process.stderr.write(`${R}no such document: ${d}${X}\n`);
      process.exit(2);
    }
  }

  if (liveness) {
    try {
      await runLiveness({ docs, repoRoot, asJson, gating, memory, agentContext, kinds, requireCitations: argv.includes('--require-citations') });
    } catch (err) {
      process.stderr.write(`${R}check-doc-citations: scan failed — ${err.message}${X}\n`);
      process.exitCode = 1;
    }
    return;
  }

  let result;
  try {
    result = scanDocuments(docs, { repoRoot });
  } catch (err) {
    // A scanner failure is a FAILURE, never a quiet clean report.
    process.stderr.write(`${R}check-doc-citations: scan failed — ${err.message}${X}\n`);
    process.exit(1);
  }

  const { summary, findings } = result;

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ summary, findings }, null, 2)}\n`);
  } else {
    for (const f of findings) {
      const c = VERDICT_COLOUR[f.verdict] ?? R;
      const where = f.docLine ? `:${f.docLine}` : '';
      const detail = f.verdict === 'moved'
        ? `now at line ${f.movedTo}`
        : (f.reason ?? '');
      process.stdout.write(
        `  ${c}${f.verdict.toUpperCase()}${X} ${f.document}${where}  ${D}${f.ref ?? ''} ${detail}${X}\n`,
      );
    }
    process.stdout.write(
      `\n${B}check-doc-citations:${X} ${summary.documentsScanned} doc(s), `
      + `${summary.citationsParsed} pinned (${summary.citationsUnpinned} unpinned) — `
      + `${summary.ok} ok, ${summary.moved} moved, ${summary.drifted} drifted, `
      + `${summary.unresolvable} unresolvable\n`,
    );
    process.stdout.write(`${D}report-only — verdicts do not fail the run.${X}\n`);
  }

  // "Parsed nothing" must not read as clean. This is the flag that makes the
  // adoption check non-vacuous.
  if (requireCitations && summary.citationsParsed === 0) {
    process.stderr.write(
      `${R}--require-citations: 0 pinned citations parsed across ${summary.documentsScanned} `
      + `document(s). A clean report over zero citations is not a pass.${X}\n`,
    );
    process.exit(1);
  }
  process.exit(0);
}

try {
  await main();
} catch (err) {
  if (err instanceof ArgvError) {
    process.stderr.write(`${R}${err.message}${X}\n`);
    process.exit(2);
  }
  throw err;
}
