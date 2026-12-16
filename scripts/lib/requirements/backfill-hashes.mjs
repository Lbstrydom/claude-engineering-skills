/**
 * Backfill `fileHashes` into `.requirements/ledger.json` for the files whose rules are provably still current.
 * Plan: docs/plans/rules-in-audits.md section 2.5, step 1. No model call.
 *
 * One-off (plan 2.5): `backfillHashes({repo})` reports; `writeBackfill({repo})` also writes the ledger of `repo`. Library only, no CLI:
 * it lives here so a test can import it, and runs from the README's one-line command.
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
import { execFileSync } from '../child-process.mjs';
import { contentHash } from './freshness.mjs';
import { loadLedger, writeLedger } from './ledger.mjs';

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
      try { treeCache.set(c, new Map(git('ls-tree', '-r', '-z', c).split('\0').filter(Boolean).map((x) => { const tab = x.indexOf('\t'); const m = x.slice(0, tab); const f = x.slice(tab + 1); const [mode, , blob] = m.split(' '); return [f, mode === '120000' ? `link:${blob}` : blob]; }))); } catch { treeCache.set(c, null); }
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
    if (String(head.get(f)).startsWith('link:')) { counts.unknown++; continue; }   // a link's blob is its target path, not the body extraction read
    if (atRead.get(f) === head.get(f) && atLanding.get(f) === head.get(f)) { counts.same++; hashes[f] = contentHash(show(ref, f)); continue; }
    counts.changed++;
    if (naive && naive.get(f) === head.get(f)) counts.naiveWrongUnchanged++;
  }
  return { hashes, counts };
}

/** Report, then write the hashes into the ledger of `repo`. Changes only `fileHashes`. */
export function writeBackfill({ repo }) {
  const dirty = execFileSync('git', ['status', '--porcelain', '--', LEDGER], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (dirty) throw new Error(`${LEDGER} in ${repo} differs from HEAD: run the backfill on a clean worktree of origin/main`);
  const { hashes, counts } = backfillHashes({ repo });
  const ledger = loadLedger({ baseDir: repo, strict: true });
  // Never overwrite a hash that is already recorded: the working-tree ledger may be newer than HEAD's history.
  writeLedger({ ...ledger, fileHashes: { ...hashes, ...(ledger.fileHashes || {}) } }, { baseDir: repo });
  return { hashes, counts };
}
