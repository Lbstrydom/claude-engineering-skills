#!/usr/bin/env node
/**
 * Backfill `fileHashes` into `.requirements/ledger.json` for the files whose rules are provably still current.
 * Plan: docs/plans/rules-in-audits.md section 2.5, step 1. No model call.
 *
 *   node docs/research/requirements-rules-trial/backfill-hashes.mjs <worktree>           report only
 *   node docs/research/requirements-rules-trial/backfill-hashes.mjs <worktree> --write   also write the ledger
 *
 * The ledger's single `extractionSourceSha` is wrong for most files: every partial run overwrites it. So the ledger's own
 * git history is replayed to find, per covered file, the commit its current rules were read at (the first ledger version
 * whose rules for that file differ from the version before) and the commit that landed them. A hash is written only when the
 * file's content is the same at both of those commits AND at HEAD (identical git blob), so no hash can vouch for rules that
 * were read from other content. A file that is gone, or whose commit cannot be reached, gets none.
 *
 * Measured at 00fb84c6: 610 covered files, 187 pass. Run against a throwaway worktree of origin/main; this changes only
 * `fileHashes`.
 */
import { execFileSync } from '../../../scripts/lib/child-process.mjs';
import { isInvokedAsScript } from '../../../scripts/lib/cli-entry.mjs';
import { contentHash } from '../../../scripts/lib/requirements/freshness.mjs';
import { loadLedger, writeLedger } from '../../../scripts/lib/requirements/ledger.mjs';

const LEDGER = '.requirements/ledger.json';

/** The rules of each covered file, as one comparable string per file. */
function signatures(ledger) {
  const m = new Map(ledger.coveredFiles.map((f) => [f, []]));
  for (const r of ledger.requirements) for (const p of r.provenance) m.get(p.file)?.push(`${r.id}|${r.assertion}|${r.seenInRuns}`);
  return new Map([...m].map(([k, v]) => [k, v.sort().join('\n')]));
}

/**
 * @param {{repo: string, ref?: string}} args
 * @returns {{hashes: Record<string, string>, counts: {same: number, changed: number, gone: number, unknown: number, naiveWrongUnchanged: number}}}
 */
export function backfillHashes({ repo, ref = 'HEAD' }) {
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'ignore'] });
  const show = (c, f) => execFileSync('git', ['show', `${c}:${f}`], { cwd: repo, maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'ignore'] });
  const commits = git('log', '--reverse', '--format=%H', ref, '--', LEDGER).trim().split('\n').filter(Boolean);
  const readAt = new Map();   // file -> the extraction commit its current rules were read at
  const landedAt = new Map(); // file -> the ledger commit that carried them
  let prev = new Map(); let prevSha = null; let last = null;
  for (const c of commits) {
    const l = JSON.parse(git('show', `${c}:${LEDGER}`));
    const sig = signatures(l);
    if (l.extractionSourceSha !== prevSha) {
      for (const [f, v] of sig) if (prev.get(f) !== v) { readAt.set(f, l.extractionSourceSha); landedAt.set(f, c); }
    }
    prev = sig; prevSha = l.extractionSourceSha; last = l;
  }
  const treeCache = new Map();
  const tree = (c) => {
    if (!c) return null;
    if (!treeCache.has(c)) {
      try { treeCache.set(c, new Map(git('ls-tree', '-r', c).trim().split('\n').filter(Boolean).map((x) => { const [m, f] = x.split('\t'); return [f, m.split(' ')[2]]; }))); } catch { treeCache.set(c, null); }
    }
    return treeCache.get(c);
  };
  const head = tree(ref);
  const hashes = {}; const counts = { same: 0, changed: 0, gone: 0, unknown: 0, naiveWrongUnchanged: 0 };
  if (!last) return { hashes, counts };
  const naive = tree(last.extractionSourceSha);
  for (const f of prev.keys()) {
    const atRead = tree(readAt.get(f)); const atLanding = tree(landedAt.get(f));
    if (!head.has(f)) { counts.gone++; continue; }
    if (!atRead || !atLanding) { counts.unknown++; continue; }
    if (atRead.get(f) === head.get(f) && atLanding.get(f) === head.get(f)) { counts.same++; hashes[f] = contentHash(show(ref, f)); continue; }
    counts.changed++;
    if (naive && naive.get(f) === head.get(f)) counts.naiveWrongUnchanged++;
  }
  return { hashes, counts };
}

function main() {
  const [repo, flag] = process.argv.slice(2);
  if (!repo) { process.stderr.write('usage: backfill-hashes.mjs <worktree> [--write]\n'); process.exit(2); }
  const { hashes, counts } = backfillHashes({ repo });
  process.stdout.write(`${JSON.stringify(counts)}\nfiles with a provable hash: ${Object.keys(hashes).length}\n`);
  if (flag === '--write') {
    const ledger = loadLedger({ baseDir: repo, strict: true });
    writeLedger({ ...ledger, fileHashes: { ...(ledger.fileHashes || {}), ...hashes } }, { baseDir: repo });
    process.stdout.write(`wrote ${LEDGER}\n`);
  }
}

if (isInvokedAsScript(import.meta.url)) main();
