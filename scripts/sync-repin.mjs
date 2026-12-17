#!/usr/bin/env node
/**
 * @fileoverview `sync-repin` — re-pin STRANDED entries in a consumer's gitignored `scripts/.sync-manifest.json`
 * (upstream report 137f312d). An entry is stranded when the manifest holds the hash of bytes a sync once wrote but the file
 * on disk is the default branch's (the sync PR was closed or never merged; a checkout was restored), so every later sync
 * reads `disk != base` and refuses the path as a consumer edit, permanently. Lives in lib/sync-repin.mjs.
 *
 * A path is re-pinned ONLY when disk == the default-branch blob AND manifest != disk. Anything else is refused with a named
 * reason and left untouched. A re-pin writes a `_notes` line (the runbook's required `TEMP - pending upstream fix` label)
 * into the manifest; the next sync rewrites the manifest and drops it.
 *
 * Usage:
 *   node scripts/sync-repin.mjs --all                    # re-pin every stranded entry (report the refused ones)
 *   node scripts/sync-repin.mjs --path <repo-relative>   # one or more named entries (repeatable)
 *   node scripts/sync-repin.mjs --all --dry-run          # print the plan, write nothing
 *   --repo-root <dir>   the consumer (default: cwd)       --ref <ref>   default-branch ref (default: origin/HEAD, else origin/main)
 *
 * Exit codes: 0 every examined path was pinned or needed nothing; 1 at least one path was REFUSED (named, untouched); 2 bad input.
 *
 * @module scripts/sync-repin
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from './lib/child-process.mjs';
import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import { MANIFEST_RELATIVE_PATH, hashFile } from './lib/sync-manifest.mjs';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import { acquireConsumerLock } from './lib/sync-consumer-io.mjs';
import { planRepin, repinNote } from './lib/sync-repin.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { assertNoSwallowedNpmFlags } from './lib/npm-swallowed-flags.mjs';

const KNOWN_FLAGS = ['--all', '--path', '--dry-run', '--repo-root', '--ref', '--help', '-h', '--selfcheck-relocation'];
const VALUE_FLAGS = new Set(['--path', '--repo-root', '--ref']);

const USAGE = `sync-repin - re-pin stranded entries in scripts/.sync-manifest.json

  node scripts/sync-repin.mjs --all [--dry-run]
  node scripts/sync-repin.mjs --path <repo-relative-path> [--path ...] [--dry-run]

  --repo-root <dir>  the consumer repository (default: cwd)
  --ref <ref>        the default-branch ref the disk must equal (default: origin/HEAD, else origin/main)
  --dry-run          print the plan, write nothing

A path is re-pinned only when disk == <ref> blob AND manifest != disk. Anything else is refused and left untouched.
Exit: 0 ok, 1 some path refused, 2 bad input.
`;

if (process.argv.includes('--selfcheck-relocation') && isInvokedAsScript(import.meta.url)) { console.log('OK'); process.exit(0); }

const git = (repoRoot, args) => spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });

/** The default-branch ref: `origin/HEAD`'s target, else origin/main. */
function defaultRef(repoRoot) {
  const r = git(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const name = r.status === 0 ? r.stdout.toString('utf8').trim() : '';
  return name || 'origin/main';
}

/** Would git itself check this path out with CRLF? `core.autocrlf=true`, or an `eol=crlf` attribute: never a hand edit of an LF checkout (audit H1/H3). */
function gitWritesCrlf(repoRoot, rel) {
  // 1. git's OWN text/binary verdict: only a path git indexes as `i/lf` is ever converted (audit R3 H1: a heuristic-binary blob with no NUL is not).
  const eol = git(repoRoot, ['ls-files', '--eol', '--', rel]);
  if (eol.status !== 0 || !/^i\/lf\s/.test(eol.stdout.toString('utf8'))) return false;
  // 2. Path attributes outrank core.autocrlf (final gate G1), and `text` unset/false outranks `eol=crlf` (R3 H5).
  const attr = git(repoRoot, ['check-attr', 'eol', 'text', '--', rel]);
  const a = `${attr.status === 0 ? attr.stdout.toString('utf8') : ''}\n`;
  if (/: text: (unset|false)\s/.test(a) || /: eol: lf\s/.test(a)) return false;
  if (/: eol: crlf\s/.test(a)) return true;
  if (!autocrlf.has(repoRoot)) autocrlf.set(repoRoot, git(repoRoot, ['config', '--get', 'core.autocrlf']).stdout.toString('utf8').trim().toLowerCase() === 'true'); // once per repo (R3 M1; keyed so an in-process second call never inherits another repo's setting, final gate G1)
  return autocrlf.get(repoRoot);
}
const autocrlf = new Map();

/**
 * sha256 of the blob at `ref:rel` in the manifest's hash format, plus the same bytes with LF -> CRLF (what a Windows `core.autocrlf`
 * checkout holds on disk, audit H6); null when the ref does not hold the path. Disk is hashed raw, so both forms must be accepted.
 */
function refHashOf(repoRoot, ref, rel) {
  const r = git(repoRoot, ['show', `${ref}:${rel}`]);
  if (r.status !== 0) return null;
  const h = (b) => 'sha256:' + crypto.createHash('sha256').update(b).digest('hex');
  const text = r.stdout.toString('latin1');
  if (text.includes('\r') || text.includes('\0') || !gitWritesCrlf(repoRoot, rel)) return [h(r.stdout)];
  return [h(r.stdout), h(Buffer.from(text.replaceAll('\n', '\r\n'), 'latin1'))];
}

/** Split `--name=value` for the value flags; a SWITCH given `=value` is an error (an ignored `--dry-run=true` would write for real). */
function normalise(tokens) {
  const out = [];
  for (const t of tokens) {
    const eq = t.startsWith('--') ? t.indexOf('=') : -1;
    if (eq === -1) { out.push(t); continue; }
    const name = t.slice(0, eq);
    if (!VALUE_FLAGS.has(name)) throw new ArgvError(`sync-repin: ${name} takes no value (got ${JSON.stringify(t)})`);
    out.push(name, t.slice(eq + 1));
  }
  return out;
}

export async function main(argv = process.argv, out = process.stdout, err = process.stderr) {
  if (argv.slice(2).includes('--help') || argv.slice(2).includes('-h')) { out.write(USAGE); return 0; }
  assertNoSwallowedNpmFlags(KNOWN_FLAGS, { cli: 'sync-repin', valueFlags: [...VALUE_FLAGS], argv });
  assertKnownFlags(argv, KNOWN_FLAGS, { cli: 'sync-repin' });
  const rest = normalise(argv.slice(2));
  const values = (name) => {
    const vs = [];
    rest.forEach((a, i) => { if (a === name) { const v = rest[i + 1]; if (v === undefined || v.startsWith('--')) throw new ArgvError(`sync-repin: ${name} requires a value`); vs.push(v); } });
    return vs;
  };
  const paths = values('--path');
  const all = rest.includes('--all');
  if (all === (paths.length > 0)) throw new ArgvError('sync-repin: give exactly one of --all or --path <repo-relative-path>');
  const dryRun = rest.includes('--dry-run');
  const repoRoot = path.resolve(values('--repo-root')[0] ?? process.cwd());
  // The consumer's sync lock, so a re-pin cannot interleave with a sync or another re-pin (audit M1). A dry run writes nothing.
  let lock = null;
  if (!dryRun) {
    try { lock = await acquireConsumerLock(repoRoot); } catch (e) { err.write(`sync-repin: cannot take the sync lock in ${repoRoot} (${e.message})\n`); return 1; }
  }
  try { return repin(); } finally { await lock?.release(); }

  function repin() {
  const manifestPath = path.join(repoRoot, MANIFEST_RELATIVE_PATH);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) {
    err.write(`sync-repin: cannot read ${MANIFEST_RELATIVE_PATH} in ${repoRoot} (${e.message})\n`);
    return 1;
  }
  const refName = values('--ref')[0] ?? defaultRef(repoRoot);
  const resolved = git(repoRoot, ['rev-parse', '--verify', '--quiet', `${refName}^{commit}`]);
  if (resolved.status !== 0) {
    err.write(`sync-repin: ref ${refName} does not resolve in ${repoRoot} - fetch it first (git fetch origin)\n`);
    return 1;
  }
  // Resolve the mutable name ONCE: every path is judged against the same commit even if a fetch advances the ref mid-run (R3 H4).
  const ref = resolved.stdout.toString('utf8').trim();
  const plan = planRepin({
    manifestFiles: manifest.files ?? {},
    paths: all ? null : paths,
    diskHash: (rel) => { try { return hashFile(path.join(repoRoot, rel)); } catch { return null; } },
    refHash: (rel) => refHashOf(repoRoot, ref, rel),
  });
  for (const p of plan.pin) out.write(`${dryRun ? 'would re-pin' : 're-pin'}  ${p.rel}\n`);
  for (const r of plan.refused) out.write(`REFUSED    ${r.rel}  (${r.reason})\n`);
  if (plan.pin.length > 0 && !dryRun) {
    // ONE write, of the hashes the PLAN approved (never re-hashed from disk at write time), with the note in the same document:
    // no window where a file edited after planning becomes the baseline (H3/H9), and no re-pin without its TEMP label (H5).
    // Re-read each approved path first: one that moved since planning is refused, not pinned.
    const stillOk = plan.pin.filter((p) => { let h = null; try { h = hashFile(path.join(repoRoot, p.rel)); } catch { /* gone */ } return h === p.to; });
    for (const p of plan.pin.filter((x) => !stillOk.includes(x))) out.write(`REFUSED    ${p.rel}  (disk-changed-during-run)\n`);
    const refusedMore = plan.pin.length - stillOk.length;
    if (stillOk.length > 0) {
      const files = { ...(manifest.files ?? {}) };
      for (const p of stillOk) files[p.rel] = p.to;
      const notes = Array.isArray(manifest._notes) ? manifest._notes : [];
      atomicWriteFileSync(manifestPath, JSON.stringify({ ...manifest, files, _notes: [...notes, repinNote(stillOk.length, ref, new Date().toISOString().slice(0, 10))] }, null, 2) + '\n');
    }
    out.write(`${stillOk.length} re-pinned, ${plan.refused.length + refusedMore} refused (ref ${ref})\n`);
    return plan.refused.length + refusedMore > 0 ? 1 : 0;
  }
  out.write(`${plan.pin.length} ${dryRun ? 'would be ' : ''}re-pinned, ${plan.refused.length} refused (ref ${ref})\n`);
  return plan.refused.length > 0 ? 1 : 0;
  }
}

if (isInvokedAsScript(import.meta.url)) {
  let code = 1;
  try { code = await main(); } catch (e) {
    if (e instanceof ArgvError) { process.stderr.write(`${e.message}\n`); code = 2; } else throw e;
  }
  await finishAndExit(code);
}
