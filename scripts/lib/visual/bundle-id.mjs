/**
 * @fileoverview Which bundle is this run? (wine report `32e707f2`.) A consumer CI job
 * that hydrates visual-audit from the upstream repo's moving main can run different gate
 * code on two runs of the same PR; the log must say which code ran, and a pin must be
 * assertable. Resolution order, most explicit first:
 *   1. env `VISUAL_AUDIT_BUNDLE_SHA` — what a CI hydrate step stamps from its checkout;
 *   2. the consumer's `scripts/.sync-manifest.json` `commitSha` (a synced install);
 *   3. `git rev-parse HEAD` — ONLY when this script sits in the source repo itself
 *      (package.json name match), never a consumer's own HEAD (that would name the wrong code);
 *   4. `unknown` — rendered as unknown, never as current.
 *
 * @module scripts/lib/visual/bundle-id
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readBundleStamp } from '../upstream/commands.mjs';

const SOURCE_REPO_NAME = 'claude-engineering-skills';
const SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * @param {object} args
 * @param {string} args.scriptDir - directory holding visual-audit.mjs
 * @param {Record<string,string|undefined>} [args.env]
 * @param {(root:string)=>{commitSha:string|null}|null} [args.readStamp]
 * @param {(dir:string)=>string|null} [args.gitHead]
 * @param {(dir:string)=>string|null} [args.packageName]
 * @returns {{sha:string|null, source:'env'|'manifest'|'git'|'unknown', short:string}}
 */
export function resolveBundleId({ scriptDir, env = process.env, readStamp = readBundleStamp, gitHead = defaultGitHead, packageName = defaultPackageName }) {
  const fromEnv = (env.VISUAL_AUDIT_BUNDLE_SHA || '').trim();
  if (SHA_RE.test(fromEnv)) return mk(fromEnv.toLowerCase(), 'env');
  // Consumer layout: <repo>/scripts/.claude-skills/visual-audit.mjs → manifest at <repo>/scripts/.sync-manifest.json
  const stamp = readStamp(path.resolve(scriptDir, '..', '..'));
  if (stamp?.commitSha && SHA_RE.test(stamp.commitSha)) return mk(stamp.commitSha.toLowerCase(), 'manifest');
  // Source layout: <repo>/scripts/visual-audit.mjs
  const sourceRoot = path.resolve(scriptDir, '..');
  if (packageName(sourceRoot) === SOURCE_REPO_NAME) {
    const head = gitHead(sourceRoot);
    if (head && SHA_RE.test(head)) return mk(head.toLowerCase(), 'git');
  }
  return { sha: null, source: 'unknown', short: 'unknown' };
}

/** `--require-bundle-sha <prefix>`: does the resolved bundle satisfy the pin? Unknown never satisfies. */
export function satisfiesPin(bundle, pin) {
  if (!pin) return true;
  const want = String(pin).trim().toLowerCase();
  return !!bundle.sha && SHA_RE.test(want) && bundle.sha.startsWith(want);
}

function mk(sha, source) { return { sha, source, short: sha.slice(0, 12) }; }

function defaultGitHead(dir) {
  try { return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}
function defaultPackageName(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).name ?? null; } catch { return null; }
}
