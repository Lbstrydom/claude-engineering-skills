/**
 * @fileoverview Install the audit runtime into a consumer's gitignored tooling
 * dir, for a repo with no package.json of its own (docs/plans/python-readiness-fixes.md, fix 2).
 *
 * Source-only: the sync calls it while it holds the consumer lock.
 *
 * The staged tree is verified and only then moved into place, so a failed or
 * offline update leaves the previous runtime working. npm only writes into a
 * directory created moments before.
 *
 * @module scripts/lib/install/private-runtime
 */
import fs from 'node:fs';
import path from 'node:path';

import { execFileSync } from '../child-process.mjs';
import { packageManagerInvocation } from '../package-manager.mjs';
import { retrySync } from '../retry-transient-fs.mjs';
import { writeConsumerFile } from '../sync-consumer-io.mjs';
import { LAYOUT_CONSTANTS } from '../sync-path-map.mjs';
import { assertContainedDestination } from './safe-destination.mjs';
import { readBundleDeps } from './bundle-deps.mjs';
import { installTimeouts, isInstallTimeout } from './deps.mjs';
import { RUNTIME_MANIFEST_NAME, hasPrivateRuntime, runtimeHome } from './runtime-home.mjs';

const TOOL = LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR;
const STAGING = `${TOOL}/.runtime-staging`;
const PREVIOUS = `${TOOL}/.runtime-previous`;
const MODULES = `${TOOL}/node_modules`;

/** Flags, not only .npmrc: an inherited `npm_config_*` variable outranks a project .npmrc, and an inherited `include=dev` outranks `omit`. */
export const RUNTIME_CI_ARGS = Object.freeze(['ci', '--omit=dev', '--include=prod', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund']);

const NPMRC = 'omit=dev\nbin-links=false\nignore-scripts=true\n';
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * The three files of the runtime, derived from this repo's own manifest and lock.
 * @param {string} sourceRoot
 * @returns {Record<'package.json'|'package-lock.json'|'.npmrc', string>}
 */
export function buildRuntimeFiles(sourceRoot) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(sourceRoot, name), 'utf-8'));
  const pkg = read('package.json');
  const lock = read('package-lock.json');
  const manifest = { name: RUNTIME_MANIFEST_NAME, private: true };
  for (const key of ['version', 'dependencies', 'devDependencies', 'overrides', 'engines']) {
    if (pkg[key] !== undefined) manifest[key] = pkg[key];
  }
  lock.name = RUNTIME_MANIFEST_NAME;
  lock.packages[''].name = RUNTIME_MANIFEST_NAME;
  return { 'package.json': json(manifest), 'package-lock.json': json(lock), '.npmrc': NPMRC };
}

/**
 * Is the tree under `dir` exactly the lock's production set? Read from npm's own
 * record (node_modules/.package-lock.json), never from an exit code.
 *
 * @param {string} dir directory holding node_modules
 * @param {{lock: object, required?: string[]}} expected
 * @returns {{complete: boolean, reason: string|null}}
 */
export function assessRuntime(dir, { lock, required = [] }) {
  let installed;
  try {
    installed = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', '.package-lock.json'), 'utf-8')).packages ?? {};
  } catch {
    return { complete: false, reason: 'npm left no record of an installed tree' };
  }
  const listed = lock.packages ?? {};
  const optional = (entry) => entry.optional === true || entry.devOptional === true;
  const problems = [];
  for (const [key, entry] of Object.entries(listed)) {
    if (!key || entry.dev === true || optional(entry)) continue;
    if (!installed[key]) problems.push(`${key} is missing`);
  }
  for (const [key, entry] of Object.entries(installed)) {
    if (!key) continue;
    const want = listed[key];
    if (!want || (want.dev === true && !optional(want))) problems.push(`${key} is not in the production set`);
    else if (want.version !== entry.version) problems.push(`${key} is ${entry.version}, the lock says ${want.version}`);
  }
  // The record says what npm meant to write; an interrupted install or a later deletion leaves a package without its manifest.
  for (const key of new Set([...Object.keys(installed), ...required.map((name) => `node_modules/${name}`)])) {
    if (key && !fs.existsSync(path.join(dir, key, 'package.json'))) problems.push(`${key} has no package.json on disk`);
  }
  if (!problems.length) return { complete: true, reason: null };
  return { complete: false, reason: `${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}` };
}

function npmCi(cwd, { args, timeoutMs }) {
  const { bin, prefix, shell } = packageManagerInvocation('npm');
  execFileSync(bin, [...prefix, ...args], {
    cwd, shell, timeout: timeoutMs, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024,
  });
}

/** The first line of npm's stderr that says something; npm leads with codes and syscall names. */
function firstUsefulLine(err) {
  const lines = String(err?.stderr ?? '').split(/\r?\n/)
    .map((line) => line.replace(/^npm (error|ERR!|warn|WARN) ?/, '').trim());
  return lines.find((line) => line && !/^(code|errno|syscall|path|dest)\b/.test(line)) ?? err?.message ?? String(err);
}

const lstat = (abs) => fs.lstatSync(abs, { throwIfNoEntry: false });

/** Removes a link as a link; `rmSync` never follows one. */
const remove = (abs) => fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

/** Contains the parent; the leaf may itself be a link, which is moved or removed, never followed. */
function leaf(repoRoot, rel) {
  const parent = assertContainedDestination({ root: repoRoot, relPath: path.posix.dirname(rel) });
  return path.join(parent, path.posix.basename(rel));
}

const tryRemove = (abs) => { try { remove(abs); } catch { /* the next run's first step clears it */ } };

/**
 * Bring a consumer's private runtime up to date. Never throws.
 *
 * @param {string} repoRoot
 * @param {object} opts
 * @param {string} opts.sourceRoot this repo's checkout
 * @param {boolean} [opts.dryRun]
 * @param {(cwd: string, o: {args: string[], timeoutMs: number}) => void} [opts.install]
 * @param {number} [opts.timeoutMs]
 * @param {() => void} [opts.onReplace] called before an existing runtime is replaced
 * @param {typeof fs.renameSync} [opts.rename]
 * @param {typeof writeConsumerFile} [opts.write]
 * @returns {{action: 'installed'|'already-satisfied'|'would-install'|'failed'|'timed-out',
 *   reason: string|null, runtimeInPlace: boolean}}
 */
export function ensurePrivateRuntime(repoRoot, {
  sourceRoot, dryRun = false, install = npmCi, timeoutMs, onReplace = () => {},
  rename = fs.renameSync, write = writeConsumerFile,
}) {
  const move = (from, to) => retrySync(() => rename(from, to), { maxRetries: 5, retryDelayMs: 100 });
  let runtimeInPlace = false;
  let staging = null;
  const result = (action, reason = null) => ({ action, reason, runtimeInPlace });
  try {
    const dir = assertContainedDestination({ root: repoRoot, relPath: TOOL });
    const modules = leaf(repoRoot, MODULES);
    const previous = leaf(repoRoot, PREVIOUS);
    // The manifest is written before node_modules and names the owner, so entries without it are not ours to replace.
    const strangers = ['package.json', 'node_modules', '.runtime-previous'].filter((name) => lstat(path.join(dir, name)));
    if (strangers.length && !hasPrivateRuntime(repoRoot)) {
      return result('failed', `${TOOL}/ holds ${strangers.join(' and ')} that this sync did not write; move or delete ${strangers.length > 1 ? 'them' : 'it'} first`);
    }
    const files = buildRuntimeFiles(sourceRoot);
    const expected = {
      lock: JSON.parse(files['package-lock.json']),
      required: (readBundleDeps(path.join(sourceRoot, 'scripts'))?.packages ?? []).filter((p) => p.required).map((p) => p.name),
    };

    // Recovery. A set-aside tree with nothing in its place goes back; otherwise the new one had landed.
    if (!dryRun && lstat(previous)) {
      if (lstat(modules)) remove(previous);
      else move(previous, modules);
    }
    runtimeInPlace = Boolean(lstat(modules));

    const same = (name) => {
      try { return fs.readFileSync(path.join(dir, name), 'utf-8') === files[name]; } catch { return false; }
    };
    const current = assessRuntime(dir, expected);
    const changed = Object.keys(files).filter((name) => !same(name));
    if (current.complete && !changed.length) return result('already-satisfied');
    if (dryRun) return result('would-install', !runtimeInPlace ? 'no runtime installed yet' : current.reason ?? `${changed.join(', ')} changed`);

    staging = assertContainedDestination({ root: repoRoot, relPath: STAGING });
    remove(staging);
    for (const [name, content] of Object.entries(files)) write(repoRoot, `${STAGING}/${name}`, content);

    const cap = installTimeouts({ timeoutMs }).requiredMs;
    let thrown = null;
    try { install(staging, { args: [...RUNTIME_CI_ARGS], timeoutMs: cap }); } catch (err) { thrown = err; }
    const staged = assessRuntime(staging, expected);
    if (!staged.complete) {
      if (thrown && isInstallTimeout(thrown)) return result('timed-out', `npm ci did not finish within ${Math.round(cap / 1000)}s`);
      return result('failed', thrown ? firstUsefulLine(thrown) : staged.reason);
    }

    // The manifest first (it claims what follows), the lock last (until it matches, the next run rebuilds).
    const publish = (name) => write(repoRoot, `${TOOL}/${name}`, files[name]);
    publish('package.json');
    if (runtimeInPlace) {
      onReplace();
      move(modules, previous);
    }
    try {
      move(path.join(staging, 'node_modules'), modules);
    } catch (err) {
      if (runtimeInPlace) move(previous, modules);
      throw err;
    }
    runtimeInPlace = true;
    publish('.npmrc');
    publish('package-lock.json');
    tryRemove(previous);
    return result('installed');
  } catch (err) {
    return result('failed', err?.message ?? String(err));
  } finally {
    if (staging) tryRemove(staging);
  }
}

/**
 * The sync's one entry point: does nothing for a repo that manages its own
 * dependencies, otherwise installs and prints what happened.
 *
 * @param {string} repoRoot
 * @param {{sourceRoot: string, dryRun?: boolean, log?: (line: string) => void,
 *   colors?: {G?: string, Y?: string, R?: string, D?: string, X?: string}}} opts
 *   plus any {@link ensurePrivateRuntime} seam
 * @returns {{private: boolean, failed: boolean}}
 */
export function syncPrivateRuntime(repoRoot, { log = console.log, colors = {}, ...opts }) {
  if (runtimeHome(repoRoot).kind !== 'private') return { private: false, failed: false };
  const { G = '', Y = '', R = '', D = '', X = '' } = colors;
  const onReplace = () => log(`  ${Y}runtime${X}  replacing the audit runtime; do not run an audit in this repo until the sync finishes`);
  const r = ensurePrivateRuntime(repoRoot, { ...opts, onReplace });
  const failed = r.action === 'failed' || r.action === 'timed-out';
  if (failed) {
    log(`  ${R}runtime ${r.action}${X} ${D}${r.reason}${X}`);
    log(`  ${D}  The skill markdown still works; the .mjs tools ${r.runtimeInPlace ? 'keep running on the runtime that is in place' : 'cannot run yet'}.${X}`);
    log(`  ${D}  Retry: check that npm can reach its registry, then re-run the same sync or install command.${X}`);
  } else if (r.action === 'would-install') {
    log(`  ${Y}runtime${X}  would install the private audit runtime in ${TOOL}/ (${r.reason})`);
  } else {
    log(`  ${G}runtime${X}  ${D}private audit runtime ${r.action === 'installed' ? 'installed in' : 'up to date in'} ${TOOL}/${X}`);
  }
  return { private: true, failed };
}
