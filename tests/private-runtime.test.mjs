/**
 * The private audit runtime for a consumer with no package.json
 * (docs/plans/python-readiness-fixes.md fix 2, proof plan §9).
 *
 * The state machine runs against a fake installer; one suite runs real npm on a
 * local tarball, so nothing here needs a registry.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';

import {
  RUNTIME_CI_ARGS, assessRuntime, buildRuntimeFiles, ensurePrivateRuntime, syncPrivateRuntime,
} from '../scripts/lib/install/private-runtime.mjs';
import { RUNTIME_MANIFEST_NAME, hasPrivateRuntime, runtimeHome } from '../scripts/lib/install/runtime-home.mjs';
import { makeInstalledProbe, assessDeclaredBundleDeps, formatUndeclaredBundleDeps, checkBundleDependencies } from '../scripts/lib/install/bundle-deps.mjs';
import { writeConsumerFile } from '../scripts/lib/sync-consumer-io.mjs';
import { LAYOUT_CONSTANTS } from '../scripts/lib/sync-path-map.mjs';
import { packageManagerInvocation } from '../scripts/lib/package-manager.mjs';
import { gitFixtureEnv, dirLink } from './helpers/fixtures.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TOOL = LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR;

const roots = [];
after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
function tmp(prefix = 'private-runtime-') {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  roots.push(d);
  return d;
}
function put(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}
const has = (root, rel) => fs.existsSync(path.join(root, rel));
const readText = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf-8');

/** A source checkout with one production dependency, one dev and one optional. */
function source({ a = '1.0.0' } = {}) {
  const root = tmp('runtime-source-');
  const pkg = { name: 'src', version: '1.0.0', dependencies: { a }, devDependencies: { d: '1.0.0' }, engines: { node: '>=22' }, scripts: { test: 'x' } };
  put(root, 'package.json', pkg);
  put(root, 'package-lock.json', {
    name: 'src', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: {
      '': { name: 'src', version: '1.0.0', dependencies: { a }, devDependencies: { d: '1.0.0' } },
      'node_modules/a': { version: a },
      'node_modules/d': { version: '1.0.0', dev: true },
      'node_modules/o': { version: '1.0.0', optional: true },
    },
  });
  put(root, 'scripts/lib/bundle-deps.json', { packages: [{ name: 'a', required: true, importers: ['x'] }] });
  return root;
}

/** Writes what npm would: the packages plus its hidden lockfile. */
function fakeCi(entries = { a: '1.0.0' }, after_ = () => {}) {
  const calls = [];
  const install = (cwd, opts) => {
    calls.push({ cwd, ...opts });
    const packages = {};
    for (const [name, version] of Object.entries(entries)) {
      put(cwd, `node_modules/${name}/package.json`, { name, version });
      put(cwd, `node_modules/${name}/index.js`, '');
      packages[`node_modules/${name}`] = { version };
    }
    put(cwd, 'node_modules/.package-lock.json', { packages });
    after_(cwd);
  };
  return { install, calls };
}

const run = (consumer, sourceRoot, opts = {}) => ensurePrivateRuntime(consumer, { sourceRoot, install: fakeCi().install, ...opts });

/** A consumer with a runtime already installed, carrying a marker to tell the old tree from a new one. */
function installed(sourceRoot = source()) {
  const consumer = tmp();
  assert.equal(run(consumer, sourceRoot).action, 'installed');
  put(consumer, `${TOOL}/node_modules/OLD`, 'old');
  return { consumer, sourceRoot };
}
const noLeftovers = (consumer) => {
  assert.ok(!has(consumer, `${TOOL}/.runtime-staging`), 'staging left behind');
  assert.ok(!has(consumer, `${TOOL}/.runtime-previous`), 'set-aside tree left behind');
};

describe('runtimeHome', () => {
  const manifest = (name) => ({ name });
  const rows = [
    ['no manifest anywhere', {}, 'private'],
    ['root package.json only', { 'package.json': manifest('app') }, 'consumer'],
    ['unparseable root package.json', { 'package.json': '{ nope' }, 'consumer'],
    ['private manifest only', { [`${TOOL}/package.json`]: manifest(RUNTIME_MANIFEST_NAME) }, 'private'],
    ['private manifest, root package.json added later', { 'package.json': manifest('app'), [`${TOOL}/package.json`]: manifest(RUNTIME_MANIFEST_NAME) }, 'private'],
    ['private manifest lost, its node_modules still shadows the root', { 'package.json': manifest('app'), [`${TOOL}/node_modules/a/index.js`]: '' }, 'private'],
    ['someone else\'s manifest in the tooling dir', { 'package.json': manifest('app'), [`${TOOL}/package.json`]: manifest('other') }, 'consumer'],
  ];
  for (const [name, files, kind] of rows) {
    it(`${name} → ${kind}`, () => {
      const root = tmp();
      for (const [rel, body] of Object.entries(files)) put(root, rel, body);
      assert.deepEqual(runtimeHome(root), { kind, dir: kind === 'private' ? path.join(root, TOOL) : root });
    });
  }
});

describe('the runtime files, from this repo\'s own manifest and lock', () => {
  const files = buildRuntimeFiles(REPO_ROOT);
  const manifest = JSON.parse(files['package.json']);
  const lock = JSON.parse(files['package-lock.json']);
  const bundle = JSON.parse(readText(REPO_ROOT, 'scripts/lib/bundle-deps.json')).packages;

  it('every bundle package is a production entry of the lock and declared in dependencies', () => {
    assert.ok(bundle.length >= 10, 'the declaration is empty: nothing was checked');
    for (const { name } of bundle) {
      assert.ok(manifest.dependencies[name], `${name} is not in dependencies`);
      assert.ok(lock.packages[`node_modules/${name}`], `${name} is not in the lock`);
      assert.notEqual(lock.packages[`node_modules/${name}`].dev, true, `${name} is dev-only in the lock`);
    }
  });

  it('carries the runtime name, no scripts, and the flags in .npmrc', () => {
    assert.equal(manifest.name, RUNTIME_MANIFEST_NAME);
    assert.equal(manifest.private, true);
    assert.equal(manifest.scripts, undefined);
    assert.equal(lock.name, RUNTIME_MANIFEST_NAME);
    assert.equal(lock.packages[''].name, RUNTIME_MANIFEST_NAME);
    assert.equal(files['.npmrc'], 'omit=dev\nbin-links=false\nignore-scripts=true\n');
  });
});

describe('ensurePrivateRuntime — what counts as installed', () => {
  it('installs an exact tree, then does nothing on an unchanged re-run', () => {
    const sourceRoot = source();
    const consumer = tmp();
    const ci = fakeCi();
    assert.equal(run(consumer, sourceRoot, { install: ci.install }).action, 'installed');
    assert.ok(hasPrivateRuntime(consumer));
    assert.ok(has(consumer, `${TOOL}/node_modules/a/package.json`));
    for (const [name, content] of Object.entries(buildRuntimeFiles(sourceRoot))) assert.equal(readText(consumer, `${TOOL}/${name}`), content);
    noLeftovers(consumer);
    assert.equal(run(consumer, sourceRoot, { install: ci.install }).action, 'already-satisfied');
    assert.equal(ci.calls.length, 1);
  });

  it('a bumped dependency reinstalls', () => {
    const { consumer } = installed();
    const ci = fakeCi({ a: '2.0.0' });
    assert.equal(run(consumer, source({ a: '2.0.0' }), { install: ci.install }).action, 'installed');
    assert.equal(ci.calls.length, 1);
    assert.ok(!has(consumer, `${TOOL}/node_modules/OLD`));
  });

  it('an install that throws but leaves a complete tree is installed', () => {
    const ci = fakeCi({ a: '1.0.0' }, () => { throw Object.assign(new Error('exit 1'), { status: 1 }); });
    assert.equal(run(tmp(), source(), { install: ci.install }).action, 'installed');
  });

  it('an optional package may be present', () => {
    assert.equal(run(tmp(), source(), { install: fakeCi({ a: '1.0.0', o: '1.0.0' }).install }).action, 'installed');
  });

  const bad = [
    ['exits 0 and leaves nothing', () => {}, /no record/],
    ['partial tree', fakeCi({}).install, /node_modules\/a is missing/],
    ['extra package', fakeCi({ a: '1.0.1', extra: '1.0.0' }).install, /extra is not in the production set/],
    ['a dev package', fakeCi({ a: '1.0.1', d: '1.0.0' }).install, /node_modules\/d is not in the production set/],
    ['wrong version', fakeCi({ a: '9.9.9' }).install, /9\.9\.9/],
  ];
  for (const [name, install, reason] of bad) {
    it(`${name}: fails, names why, and keeps the previous runtime`, () => {
      const { consumer } = installed();
      const r = run(consumer, source({ a: '1.0.1' }), { install });
      assert.equal(r.action, 'failed');
      assert.equal(r.runtimeInPlace, true);
      assert.match(r.reason, reason);
      assert.equal(readText(consumer, `${TOOL}/node_modules/OLD`), 'old');
      noLeftovers(consumer);
    });
  }

  it('a killed install is reported as timed out', () => {
    const r = run(tmp(), source(), { install: () => { throw Object.assign(new Error('killed'), { code: 'ETIMEDOUT' }); } });
    assert.equal(r.action, 'timed-out');
    assert.equal(r.runtimeInPlace, false);
  });

  it('never throws, and the report names the retry and what still works', () => {
    const lines = [];
    const offline = () => {
      throw Object.assign(new Error('exit 1'), { stderr: 'npm error code ENOTFOUND\nnpm error syscall getaddrinfo\nnpm error network request failed, reason: offline\n' });
    };
    const consumer = tmp();
    const r = syncPrivateRuntime(consumer, { sourceRoot: source(), install: offline, log: (l) => lines.push(l) });
    assert.deepEqual(r, { private: true, failed: true });
    const out = lines.join('\n');
    assert.match(out, /network request failed, reason: offline/);
    assert.match(out, /skill markdown still works/);
    assert.match(out, /cannot run yet/);
    assert.match(out, /re-run the same sync or install command/);
    assert.doesNotMatch(out, /do not run an audit/, 'nothing was being replaced');
    assert.equal(ensurePrivateRuntime(tmp(), { sourceRoot: path.join(consumer, 'no-such-source') }).action, 'failed');
  });

  it('warns about concurrent audits only when it replaces a runtime', () => {
    const { consumer } = installed();
    const lines = [];
    syncPrivateRuntime(consumer, { sourceRoot: source({ a: '2.0.0' }), install: fakeCi({ a: '2.0.0' }).install, log: (l) => lines.push(l) });
    assert.match(lines.join('\n'), /do not run an audit/);
  });

  it('leaves a consumer with its own package.json alone', () => {
    const consumer = tmp();
    put(consumer, 'package.json', { name: 'app' });
    const ci = fakeCi();
    assert.deepEqual(syncPrivateRuntime(consumer, { sourceRoot: source(), install: ci.install, log: () => {} }), { private: false, failed: false });
    assert.equal(ci.calls.length, 0);
    assert.ok(!has(consumer, TOOL));
  });

  it('a dry run only says what it would do', () => {
    const consumer = tmp();
    const ci = fakeCi();
    assert.equal(run(consumer, source(), { dryRun: true, install: ci.install }).action, 'would-install');
    assert.equal(ci.calls.length, 0);
    assert.ok(!has(consumer, TOOL));
  });
});

describe('ensurePrivateRuntime — every interruption point', () => {
  const offline = () => { throw new Error('offline'); };
  const toolPath = (consumer, rel) => path.join(consumer, TOOL, rel);
  const bumped = () => source({ a: '2.0.0' });

  it('after the old tree was set aside: it is put back, even when the new install fails', () => {
    const { consumer } = installed();
    fs.renameSync(toolPath(consumer, 'node_modules'), toolPath(consumer, '.runtime-previous'));
    const r = run(consumer, bumped(), { install: offline });
    assert.equal(r.action, 'failed');
    assert.equal(r.runtimeInPlace, true);
    assert.equal(readText(consumer, `${TOOL}/node_modules/OLD`), 'old');
    noLeftovers(consumer);
  });

  it('after the new tree moved in: the old one is deleted and the metadata difference rebuilds', () => {
    const { consumer } = installed();
    const next = bumped();
    fs.renameSync(toolPath(consumer, 'node_modules'), toolPath(consumer, '.runtime-previous'));
    fakeCi({ a: '2.0.0' }).install(path.join(consumer, TOOL), {});
    const ci = fakeCi({ a: '2.0.0' });
    assert.equal(run(consumer, next, { install: ci.install }).action, 'installed');
    assert.equal(ci.calls.length, 1, 'the files still describe the old runtime, so it rebuilds');
    noLeftovers(consumer);
  });

  it('a leftover staging directory is discarded', () => {
    const { consumer, sourceRoot } = installed();
    put(consumer, `${TOOL}/.runtime-staging/junk`, 'x');
    put(consumer, `${TOOL}/node_modules/.package-lock.json`, { packages: {} });
    assert.equal(run(consumer, sourceRoot).action, 'installed');
    noLeftovers(consumer);
  });

  it('the move-in fails: the old runtime goes back', () => {
    const { consumer } = installed();
    const rename = (from, to) => {
      if (from.includes('.runtime-staging')) throw Object.assign(new Error('disk says no'), { code: 'EIO' });
      fs.renameSync(from, to);
    };
    const r = run(consumer, bumped(), { install: fakeCi({ a: '2.0.0' }).install, rename });
    assert.equal(r.action, 'failed');
    assert.equal(r.runtimeInPlace, true);
    assert.equal(readText(consumer, `${TOOL}/node_modules/OLD`), 'old');
    noLeftovers(consumer);
  });

  it('a metadata write fails: reported, and the next run ends complete', () => {
    const { consumer } = installed();
    const next = bumped();
    const write = (root, rel, content) => {
      if (rel === `${TOOL}/package-lock.json`) throw new Error('write refused');
      return writeConsumerFile(root, rel, content);
    };
    const r = run(consumer, next, { install: fakeCi({ a: '2.0.0' }).install, write });
    assert.equal(r.action, 'failed');
    assert.match(r.reason, /write refused/);
    assert.equal(r.runtimeInPlace, true);
    assert.equal(run(consumer, next, { install: fakeCi({ a: '2.0.0' }).install }).action, 'installed');
    assert.equal(assessRuntime(path.join(consumer, TOOL), { lock: JSON.parse(buildRuntimeFiles(next)['package-lock.json']) }).complete, true);
    noLeftovers(consumer);
  });
});

describe('ensurePrivateRuntime — only replaces what it wrote', () => {
  const rows = {
    'a node_modules with no manifest': { 'node_modules/mine/index.js': 'mine' },
    'a manifest with another name': { 'package.json': { name: 'other' } },
    'a set-aside tree with no manifest': { '.runtime-previous/mine/index.js': 'mine' },
    'an unreadable manifest': { 'package.json': '{ nope', 'node_modules/mine/index.js': 'mine' },
  };
  for (const [name, files] of Object.entries(rows)) {
    it(`${name}: refused before npm runs, untouched, and named`, () => {
      const consumer = tmp();
      for (const [rel, body] of Object.entries(files)) put(consumer, `${TOOL}/${rel}`, body);
      const contents = () => Object.keys(files).map((rel) => readText(consumer, `${TOOL}/${rel}`));
      const before = contents();
      const ci = fakeCi();
      const r = run(consumer, source(), { install: ci.install });
      assert.equal(r.action, 'failed');
      assert.match(r.reason, /did not write; move or delete/);
      assert.equal(ci.calls.length, 0);
      assert.deepEqual(contents(), before);
    });
  }

  it('the first install, stopped before the modules land, is still recognised as ours', () => {
    const consumer = tmp();
    const sourceRoot = source();
    const rename = () => { throw Object.assign(new Error('disk says no'), { code: 'EIO' }); };
    assert.equal(run(consumer, sourceRoot, { rename }).action, 'failed');
    assert.equal(run(consumer, sourceRoot).action, 'installed');
  });

  it('a package whose files were deleted is noticed even though the npm record lists it', () => {
    const { consumer, sourceRoot } = installed();
    fs.unlinkSync(path.join(consumer, TOOL, 'node_modules/a/package.json'));
    const ci = fakeCi();
    assert.equal(run(consumer, sourceRoot, { install: ci.install }).action, 'installed');
    assert.equal(ci.calls.length, 1);
  });
});

describe('ensurePrivateRuntime — links are never followed', () => {
  it('a linked node_modules is moved as a link; the directory it pointed at is unchanged', () => {
    const consumer = tmp();
    const outside = tmp('runtime-outside-');
    put(outside, 'keep.txt', 'mine');
    fs.mkdirSync(path.join(consumer, TOOL), { recursive: true });
    dirLink(outside, path.join(consumer, TOOL, 'node_modules'));
    put(consumer, `${TOOL}/package.json`, { name: RUNTIME_MANIFEST_NAME });
    assert.equal(run(consumer, source()).action, 'installed');
    assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
    assert.equal(fs.lstatSync(path.join(consumer, TOOL, 'node_modules')).isSymbolicLink(), false);
    noLeftovers(consumer);
  });

  it('a linked staging directory: whatever it points at is unchanged', () => {
    const { consumer } = installed();
    const outside = tmp('runtime-outside-');
    put(outside, 'keep.txt', 'mine');
    dirLink(outside, path.join(consumer, TOOL, '.runtime-staging'));
    run(consumer, source({ a: '2.0.0' }), { install: fakeCi({ a: '2.0.0' }).install });
    assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
  });

  it('a linked tooling dir is refused before npm runs', () => {
    const consumer = tmp();
    const outside = tmp('runtime-outside-');
    fs.mkdirSync(path.join(consumer, 'scripts'), { recursive: true });
    dirLink(outside, path.join(consumer, TOOL));
    const ci = fakeCi();
    const r = run(consumer, source(), { install: ci.install });
    assert.equal(r.action, 'failed');
    assert.equal(ci.calls.length, 0);
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});

describe('npm options', () => {
  it('passes the flags on the command line', () => {
    const ci = fakeCi();
    run(tmp(), source(), { install: ci.install });
    assert.deepEqual(ci.calls[0].args, [...RUNTIME_CI_ARGS]);
    for (const flag of ['ci', '--omit=dev', '--include=prod', '--ignore-scripts', '--no-bin-links']) assert.ok(ci.calls[0].args.includes(flag), flag);
    assert.ok(ci.calls[0].timeoutMs > 0);
  });

  it('real npm ci: a hostile npm_config_ignore_scripts=false does not run a dependency\'s install script', () => {
    const sourceRoot = tmp('runtime-real-');
    const dep = tmp('runtime-dep-');
    put(dep, 'package.json', {
      name: 'hooked', version: '1.0.0', bin: { hooked: 'bin.js' },
      scripts: { install: 'node -e "require(\'fs\').writeFileSync(\'ran.txt\',\'x\')"' },
    });
    put(dep, 'bin.js', '#!/usr/bin/env node\n');
    const npm = (cwd, args) => {
      const { bin, prefix, shell } = packageManagerInvocation('npm');
      return execFileSync(bin, [...prefix, ...args], { cwd, shell, stdio: 'pipe', encoding: 'utf-8' });
    };
    const tarball = path.join(sourceRoot, npm(sourceRoot, ['pack', dep]).trim().split(/\r?\n/).pop());
    const spec = `file:${tarball.replaceAll('\\', '/')}`;
    put(sourceRoot, 'package.json', { name: 'src', version: '1.0.0', dependencies: { hooked: spec } });
    put(sourceRoot, 'package-lock.json', {
      name: 'src', version: '1.0.0', lockfileVersion: 3, requires: true,
      packages: {
        '': { name: 'src', version: '1.0.0', dependencies: { hooked: spec } },
        'node_modules/hooked': {
          version: '1.0.0', resolved: spec, hasInstallScript: true, bin: { hooked: 'bin.js' },
          integrity: `sha512-${crypto.createHash('sha512').update(fs.readFileSync(tarball)).digest('base64')}`,
        },
      },
    });
    put(sourceRoot, 'scripts/lib/bundle-deps.json', { packages: [{ name: 'hooked', required: true, importers: ['x'] }] });

    const before = process.env.npm_config_ignore_scripts;
    process.env.npm_config_ignore_scripts = 'false';
    try {
      const consumer = tmp();
      const r = ensurePrivateRuntime(consumer, { sourceRoot });
      assert.equal(r.action, 'installed', r.reason);
      assert.ok(!has(consumer, `${TOOL}/node_modules/hooked/ran.txt`), 'the install script ran');
      assert.ok(!has(consumer, `${TOOL}/node_modules/.bin`), 'bin links were created');

      // Control: the same tree without the flag does run it, so the check above can fail.
      const control = tmp('runtime-control-');
      for (const name of ['package.json', 'package-lock.json']) put(control, name, readText(consumer, `${TOOL}/${name}`));
      put(control, '.npmrc', 'ignore-scripts=true\n');
      npm(control, ['ci', '--no-audit', '--no-fund']);
      assert.ok(has(control, 'node_modules/hooked/ran.txt'), 'control: the script never runs, so the test proves nothing');
    } finally {
      if (before === undefined) delete process.env.npm_config_ignore_scripts;
      else process.env.npm_config_ignore_scripts = before;
    }
  });
});

describe('what reads the private runtime', () => {
  it('health checks resolve from the tooling dir and never suggest editing a manifest', () => {
    const { consumer } = installed();
    const probe = makeInstalledProbe(consumer);
    assert.equal(probe('a'), true);
    assert.equal(probe('not-there'), false);

    const bundle = tmp('runtime-bundle-');
    put(bundle, 'lib/bundle-deps.json', { packages: [{ name: 'a', required: true }, { name: 'gone', required: true, importers: ['x'] }] });
    const r = assessDeclaredBundleDeps(consumer, bundle);
    assert.equal(r.private, true);
    assert.deepEqual(r.undeclared.map((p) => p.name), ['gone']);
    assert.deepEqual(r.uncommitted, [], 'a gitignored manifest has no HEAD copy to compare');
    assert.equal(r.command, null);
    const text = formatUndeclaredBundleDeps(r).lines.join('\n');
    assert.match(text, /private runtime manifest/);
    assert.match(text, /re-run the sync/);
    assert.doesNotMatch(text, /package\.json|npm |knip/);

    const seen = [];
    const report = { section: () => {}, pass: (...a) => seen.push(a), warn: (...a) => seen.push(a), fail: (...a) => seen.push(a) };
    checkBundleDependencies(report, consumer, bundle);
    const out = seen.flat().join('\n');
    assert.match(out, /re-run the sync/);
    assert.doesNotMatch(out, /npm (i|install|add) /);
  });

  it('an uninstalled private runtime is unmeasured, not clean', () => {
    const r = assessDeclaredBundleDeps(tmp(), path.join(REPO_ROOT, 'scripts'));
    assert.equal(r.measured, false);
    assert.match(r.reason, /private audit runtime is not installed/);
  });

  it('a hydrated worktree copy resolves a package', () => {
    const root = tmp('runtime-hydrate-');
    const main = path.join(root, 'main');
    const wt = path.join(root, 'wt');
    const env = gitFixtureEnv();
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'pipe' });
    fs.mkdirSync(main);
    git(main, 'init', '-q');
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    git(main, 'worktree', 'add', '-q', '--detach', wt);
    assert.equal(run(main, source()).action, 'installed');
    put(main, 'scripts/.sync-manifest.json', {
      generatedAt: '2026-12-23T00:00:00Z', repo: 'o/r', branch: 'main', commitSha: 'a'.repeat(40),
      files: { [`${TOOL}/a.mjs`]: `sha256:${'0'.repeat(64)}` },
    });
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'hydrate-bootstrap.mjs')], { cwd: wt, env, encoding: 'utf-8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(hasPrivateRuntime(wt));
    assert.ok(createRequire(path.join(wt, TOOL, 'probe.cjs')).resolve('a/package.json').startsWith(fs.realpathSync(wt)));
  });
});
