/**
 * @fileoverview Which bundle is this run? (wine report `32e707f2`.) A consumer CI job
 * that hydrates visual-audit from the upstream repo's moving main can run different gate
 * code on two runs of the same PR; the log must say which code ran, and a pin must be
 * assertable. Resolution order, most explicit first:
 *   1. env `VISUAL_AUDIT_BUNDLE_SHA` — what a CI hydrate step stamps from its checkout;
 *   2. the consumer's `scripts/.sync-manifest.json` `commitSha` (a synced install);
 *   3. `git rev-parse HEAD` — ONLY when this script sits in the source repo itself
 *      (package.json name match), never a consumer's own HEAD (that would name the wrong code);
 *      a dirty bundle is reported `dirty` and never satisfies a pin;
 *   4. `unknown` — rendered as unknown, never as current.
 *
 * Honest limit: the env stamp names the CHECKOUT the hydrate step was told about, not the bytes
 * copied (the CLI also prints a content digest of the bundle files so a mismatch is visible).
 *
 * @module scripts/lib/visual/bundle-id
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from '../child-process.mjs';
import { createHash } from 'node:crypto';
import { readBundleStamp } from '../upstream/commands.mjs';

const SOURCE_REPO_NAME = 'claude-engineering-skills';
const SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * @param {object} args
 * @param {string} args.scriptDir - directory holding visual-audit.mjs
 * @param {Record<string,string|undefined>} [args.env]
 * @param {(root:string)=>{commitSha:string|null}|null} [args.readStamp]
 * @param {(dir:string)=>string|null} [args.gitHead]
 * @param {(dir:string)=>boolean} [args.gitDirty] - true when the bundle files differ from HEAD
 * @param {(dir:string)=>string|null} [args.packageName]
 * @returns {{sha:string|null, source:'env'|'manifest'|'git'|'unknown', short:string}}
 */
export function resolveBundleId({ scriptDir, env = process.env, readStamp = readBundleStamp, gitHead = defaultGitHead, gitDirty = defaultGitDirty, packageName = defaultPackageName }) {
  const rawEnv = (env.VISUAL_AUDIT_BUNDLE_SHA || '').trim();
  // A PRESENT but malformed stamp is a broken hydrate, never a reason to fall through to an older source.
  if (rawEnv && !SHA_RE.test(rawEnv)) return { sha: null, source: 'unknown', short: 'unknown', note: 'VISUAL_AUDIT_BUNDLE_SHA is set but is not a hex sha' };
  if (rawEnv) return mk(rawEnv.toLowerCase(), 'env');
  // Source layout: <repo>/scripts/visual-audit.mjs. Checked FIRST so a source checkout never
  // picks up an unrelated manifest from a directory above it.
  const sourceRoot = path.resolve(scriptDir, '..');
  if (packageName(sourceRoot) === SOURCE_REPO_NAME) {
    const head = gitHead(sourceRoot);
    if (head && SHA_RE.test(head)) {
      // Local edits to the executing code mean HEAD does not name what ran: never satisfies a pin.
      return { ...mk(head.toLowerCase(), 'git'), dirty: gitDirty(sourceRoot) !== false };
    }
    return { sha: null, source: 'unknown', short: 'unknown' };
  }
  // Consumer layout: <repo>/scripts/.claude-skills/visual-audit.mjs → <repo>/scripts/.sync-manifest.json
  const stamp = readStamp(path.resolve(scriptDir, '..', '..'));
  if (stamp?.commitSha && SHA_RE.test(stamp.commitSha)) return mk(stamp.commitSha.toLowerCase(), 'manifest');
  return { sha: null, source: 'unknown', short: 'unknown' };
}

/** `--require-bundle-sha <prefix>`: does the resolved bundle satisfy the pin? Unknown never satisfies. */
export function satisfiesPin(bundle, pin) {
  if (!pin) return true;
  const want = String(pin).trim().toLowerCase();
  return !!bundle.sha && !bundle.dirty && SHA_RE.test(want) && bundle.sha.startsWith(want);
}

function mk(sha, source) { return { sha, source, short: sha.slice(0, 12) }; }

/** `true` = the bundle files differ from HEAD (or git could not say, which fails closed). */
function defaultGitDirty(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'status', '--porcelain', '--', 'scripts/visual-audit.mjs', 'scripts/lib'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0;
  } catch { return true; }
}

function defaultGitHead(dir) {
  try { return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}
function defaultPackageName(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).name ?? null; } catch { return null; }
}

/**
 * sha256 (12 hex) over the bytes of the executing bundle: visual-audit.mjs and EVERY relative
 * module it statically imports, transitively (line endings folded). Printed beside the sha so
 * two runs claiming one sha but running different files differ in the log. `unreadable` never
 * reads as a digest.
 */
export function bundleContentDigest(scriptDir, entry = 'visual-audit.mjs') {
  try {
    const seen = new Set();
    const queue = [path.resolve(scriptDir, entry)];
    while (queue.length) {
      const f = queue.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      const src = fs.readFileSync(f, 'utf-8');
      for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'";]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|(?:^|\n)\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
        queue.push(path.resolve(path.dirname(f), m[1] || m[2]));
      }
    }
    const h = createHash('sha256');
    for (const f of [...seen].sort()) h.update(path.relative(scriptDir, f).replace(/\\/g, '/')).update(fs.readFileSync(f, 'utf-8').replace(/\r\n/g, '\n'));
    return h.digest('hex').slice(0, 12);
  } catch { return 'unreadable'; }
}
