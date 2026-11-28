// Contract guard for `discoverLocalEnvPath` — which `.env` a process loads.
//
// The bug class, reproduced live 2026-08-17: the resolver walked up from cwd
// and returned the FIRST `.env` it found, consulting git only if that walk came
// up empty. A linked worktree at `C:/tmp/ces-bakeoff` sat one level below a
// stray, months-old `C:/tmp/.env`; the walk returned the stray, so the git
// branches — added to fix the 2026-08-15 worktree incident — were never
// reached. Five provider credentials were unset while the repo's own `.env`
// carried every one of them. The failure is silent AND expensive: a missing
// provider key makes a bake-off arm record `skipped-no-key` rather than error,
// so a campaign pays for five arms before the completeness check rejects the
// snapshot.
//
// The invariant under test: an `.env` outside the current git repository can
// never shadow the repository's own.
//
// Three things keep this suite from going vacuously green:
//   1. `legacyDiscover` — the pre-fix algorithm, verbatim. Every reproduction
//      asserts it picks the WRONG file, which is what makes the fixture a
//      reproduction rather than a shape that would have passed all along.
//   2. A cross-check that the stray fixture `.env` is genuinely readable, so
//      "the repo's .env won" can't be an artefact of an unbuilt fixture.
//   3. The end-to-end cases read the value back out of a child's `process.env`
//      — what a real CLI receives, not what the resolver believes it returned.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverLocalEnvPath } from '../scripts/lib/shared-cloud-config.mjs';
import { mkdtemp, gitFixtureEnv } from './helpers/fixtures.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORACLE = path.join(REPO_ROOT, 'scripts', 'lib', 'load-env.mjs');

const cleanups = [];
after(() => {
  for (const dir of cleanups) {
    // Windows holds handles briefly after a git worktree teardown — the retry
    // form is mandatory here (tests/rmsync-retry-guard.test.mjs).
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
  }
});

const git = (args, cwd) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8', env: gitFixtureEnv() });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r;
};

/**
 * The pre-2026-08-17 implementation of `discoverLocalEnvPath`, copied verbatim
 * from `scripts/lib/shared-cloud-config.mjs`.
 *
 * It is here as a NEGATIVE CONTROL, not as a fallback: each reproduction below
 * asserts that this resolves the stray file. Without it a fixture could drift
 * into a shape the old code would also have got right, and the suite would keep
 * passing while proving nothing. When this control fails, the fixture stopped
 * reproducing the bug — fix the fixture, do not delete the assertion.
 */
function legacyDiscover(cwd) {
  let dir = cwd;
  while (dir) {
    const p = path.join(dir, '.env');
    if (fs.existsSync(p)) return p;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  try {
    const gitRoot = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8' }).stdout.trim();
    const p = path.join(gitRoot, '.env');
    if (fs.existsSync(p)) return p;
  } catch { /* not a git repo */ }
  return null;
}

/** Resolver + the notices it emitted, so the stderr contract is assertable. */
function discover(cwd) {
  const notices = [];
  const resolved = discoverLocalEnvPath(cwd, { onNotice: (n) => notices.push(n) });
  return { resolved, notices };
}

/** Path equality that survives Windows drive-letter case and separators. */
function samePath(a, b) {
  assert.ok(a, `expected a path, got ${a}`);
  const norm = (p) => {
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  assert.equal(norm(a), norm(b), `expected ${b}\n     got ${a}`);
}

/**
 * The exact production shape: a directory holding an unrelated `.env`, with a
 * git repo (and, on request, a linked worktree) beneath it.
 *
 * `base/.env`          — the stray. Not in any repository.
 * `base/main/.env`     — the repo's own. Gitignored, as in production.
 * `base/wt`            — a linked worktree of `base/main`, no `.env` of its own.
 */
function makeFixture({ stray = true, repoEnv = true, worktree = null } = {}) {
  const base = mkdtemp('local-env-');
  cleanups.push(base);
  if (stray) fs.writeFileSync(path.join(base, '.env'), 'ENV_PROBE=stray-outside-repo\n');

  const main = path.join(base, 'main');
  fs.mkdirSync(main, { recursive: true });
  git(['init', '-b', 'main'], main);
  git(['config', 'user.email', 'test@example.com'], main);
  git(['config', 'user.name', 'Test'], main);
  git(['config', 'commit.gpgsign', 'false'], main);
  fs.writeFileSync(path.join(main, 'README.md'), '# fixture\n');
  fs.writeFileSync(path.join(main, '.gitignore'), '.env\n');
  git(['add', '.'], main);
  git(['commit', '-m', 'init'], main);
  if (repoEnv) fs.writeFileSync(path.join(main, '.env'), 'ENV_PROBE=repo-own\n');

  let wt = null;
  if (worktree) {
    // `sibling` — outside the checkout, below the stray: the measured shape.
    // `nested`  — this repo's own `<repo>/.claude/worktrees/<name>` layout.
    wt = worktree === 'nested'
      ? path.join(main, '.claude', 'worktrees', 'wt')
      : path.join(base, 'wt');
    git(['worktree', 'add', '-b', `wt-${worktree}`, wt], main);
    assert.ok(!fs.existsSync(path.join(wt, '.env')), 'fixture invalid: worktree has its own .env');
  }
  return { base, main, wt, strayEnv: path.join(base, '.env'), repoEnvPath: path.join(main, '.env') };
}

// ── The reproduction ───────────────────────────────────────────────────────

describe('discoverLocalEnvPath — an .env outside the repo cannot shadow the repo\'s own', () => {
  it('sibling worktree below a stray .env: the REPO\'s .env wins (the 2026-08-17 repro)', () => {
    const f = makeFixture({ worktree: 'sibling' });

    // The fixture actually discriminates: the old algorithm picks the stray.
    // If this line ever fails, the reproduction has gone vacuous.
    samePath(legacyDiscover(f.wt), f.strayEnv);
    assert.equal(fs.readFileSync(f.strayEnv, 'utf-8').trim(), 'ENV_PROBE=stray-outside-repo',
      'fixture invalid: the stray .env is not readable, so "the repo won" proves nothing');

    const { resolved, notices } = discover(f.wt);
    samePath(resolved, f.repoEnvPath);
    assert.deepEqual(notices.map((n) => n.reason), ['main-worktree'],
      'a resolution that is not this worktree\'s own root .env must not be silent');
    samePath(notices[0].path, f.repoEnvPath);
  });

  it('nested worktree (<repo>/.claude/worktrees/<name>): resolves to the main checkout', () => {
    const f = makeFixture({ worktree: 'nested' });
    const { resolved, notices } = discover(f.wt);
    samePath(resolved, f.repoEnvPath);
    assert.deepEqual(notices.map((n) => n.reason), ['main-worktree']);
  });

  it('repo with NO .env at all: returns null rather than the stray above it', () => {
    // The sharpest form of the invariant — there is a readable .env one level
    // up and the correct answer is still "this repo has none".
    const f = makeFixture({ repoEnv: false });
    samePath(legacyDiscover(f.main), f.strayEnv);   // control: the old code took it

    const { resolved, notices } = discover(f.main);
    assert.equal(resolved, null, `leaked an .env from outside the repo: ${resolved}`);
    assert.deepEqual(notices, []);
  });

  it('deep subdirectory of a repo with no .env: still never escapes upward', () => {
    const f = makeFixture({ repoEnv: false });
    const deep = path.join(f.main, 'a', 'b', 'c');
    fs.mkdirSync(deep, { recursive: true });
    samePath(legacyDiscover(deep), f.strayEnv);     // control

    assert.equal(discover(deep).resolved, null);
  });
});

// ── Preserved behaviour ────────────────────────────────────────────────────

describe('discoverLocalEnvPath — the cases that must keep working', () => {
  it('repo root: finds its own .env, silently', () => {
    const f = makeFixture({ stray: false });
    const { resolved, notices } = discover(f.main);
    samePath(resolved, f.repoEnvPath);
    assert.deepEqual(notices, [], 'the ordinary resolution must emit nothing');
  });

  it('consumer repo run from a subdirectory: finds the consumer\'s ROOT .env', () => {
    // The use case the old walk-up existed to serve. It is preserved because the
    // walk still happens — it just stops at the repo boundary.
    const f = makeFixture({ stray: true });
    const sub = path.join(f.main, 'scripts', 'deep');
    fs.mkdirSync(sub, { recursive: true });

    const { resolved, notices } = discover(sub);
    samePath(resolved, f.repoEnvPath);
    assert.deepEqual(notices, [], 'the repo root .env is the ordinary answer, even from a subdirectory');
  });

  it('nearest-wins INSIDE the repo: a package-level .env still beats the root one', () => {
    const f = makeFixture({ stray: false });
    const pkg = path.join(f.main, 'packages', 'api');
    fs.mkdirSync(pkg, { recursive: true });
    const pkgEnv = path.join(pkg, '.env');
    fs.writeFileSync(pkgEnv, 'ENV_PROBE=package-level\n');

    const { resolved, notices } = discover(pkg);
    samePath(resolved, pkgEnv);
    // Inside the repo, but not the root .env — named, per the same rule.
    assert.deepEqual(notices.map((n) => n.reason), ['repo-subdirectory']);
  });

  it('outside any git repository: the unbounded walk still applies', () => {
    // There is no repository boundary to respect here, so legacy behaviour is
    // the honest answer — and it is reported rather than assumed.
    const base = mkdtemp('local-env-nogit-');
    cleanups.push(base);
    fs.writeFileSync(path.join(base, '.env'), 'ENV_PROBE=loose\n');
    const deep = path.join(base, 'x', 'y');
    fs.mkdirSync(deep, { recursive: true });

    const { resolved, notices } = discover(deep);
    samePath(resolved, path.join(base, '.env'));
    assert.deepEqual(notices.map((n) => n.reason), ['outside-repo']);
  });

  it('negative control: no .env anywhere reachable reports absence', () => {
    // Without this, every green above could be a value leaking in from the
    // ambient environment rather than the fixture.
    const f = makeFixture({ stray: false, repoEnv: false });
    assert.equal(discover(f.main).resolved, null);
  });
});

// ── End-to-end: what the CLI actually receives ─────────────────────────────

/**
 * Import the env oracle in a child rooted at `cwd` and report what landed in
 * `process.env`. A child, deliberately: a static import hoists above any
 * in-test `process.env` mutation, so an in-process assertion would silently
 * test the wrong thing.
 */
function loadEnvFrom(cwd, { home, extraEnv = {} }) {
  const code =
    `await import(${JSON.stringify(pathToFileURL(ORACLE).href)});\n` +
    'process.stdout.write(JSON.stringify({ probe: process.env.ENV_PROBE ?? null }));';
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd,
    encoding: 'utf-8',
    env: {
      ...gitFixtureEnv(),
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,   // git/node need these on Windows
      ComSpec: process.env.ComSpec,
      HOME: home,
      USERPROFILE: home,                    // shared-layer lookup, Windows
      AUDIT_LOOP_DISABLE_SHARED: '1',       // isolate the cwd/.env layer
      ENV_PROBE: undefined,
      ...extraEnv,
    },
  });
  assert.equal(res.status, 0, `child failed: ${res.stderr}`);
  return { probe: JSON.parse(res.stdout).probe, stderr: res.stderr };
}

describe('load-env oracle — end-to-end through the real loader', () => {
  it('a worktree below a stray .env loads the REPO\'s credentials', () => {
    const f = makeFixture({ worktree: 'sibling' });
    const { probe, stderr } = loadEnvFrom(f.wt, { home: path.join(f.base, 'home') });
    assert.equal(probe, 'repo-own', 'the CLI received the stray .env, not the repo\'s');
    assert.match(stderr, /\[env\] \.env resolved from the MAIN worktree/,
      'crossing out of this worktree must be visible on stderr');
  });

  it('DOTENV_CONFIG_PATH still short-circuits everything', () => {
    // `load-shared-env.mjs::loadCwdLayer` consults the resolver only when this
    // is unset. An explicit operator override outranks any discovery rule.
    const f = makeFixture({ worktree: 'sibling' });
    const explicit = path.join(f.base, 'explicit.env');
    fs.writeFileSync(explicit, 'ENV_PROBE=explicit-override\n');

    const { probe } = loadEnvFrom(f.wt, {
      home: path.join(f.base, 'home'),
      extraEnv: { DOTENV_CONFIG_PATH: explicit },
    });
    assert.equal(probe, 'explicit-override');
  });
});

// ── Layering: a worktree .env sits OVER the main checkout's, never instead of it ──
//
// The incident (2026-11-28, a work consumer on the Azure profile): a one-line
// worktree `.env` (`FINAL_REVIEW_PROVIDER=gemini`) REPLACED the main checkout's,
// so `OPENAI_API_KEY` fell through to a stale `~/.audit-loop.env` key and the
// audit died on a 401. Every case reads the values back out of a child's
// `process.env` through the real loader. Negative control: an OPERATOR pin to
// the worktree file is the old single-file behaviour, and must still lose the
// main checkout's keys — if it ever stops doing so, these cases prove nothing.

function loadKeysFrom(cwd, keys, { home, extraEnv = {} }) {
  const code =
    `await import(${JSON.stringify(pathToFileURL(ORACLE).href)});\n` +
    `const out = {}; for (const k of ${JSON.stringify(keys)}) out[k] = process.env[k] ?? null;\n` +
    'process.stdout.write(JSON.stringify(out));';
  const env = {
    ...gitFixtureEnv(), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
    HOME: home, USERPROFILE: home, AUDIT_LOOP_DISABLE_SHARED: '1', ...extraEnv,
  };
  for (const k of [...keys, 'DOTENV_CONFIG_PATH', '_AUDIT_LOOP_ENV_PINNED', '_AUDIT_LOOP_ENV_LAYERED', '_AUDIT_LOOP_ENV_INJECTED']) {
    if (!(k in extraEnv)) delete env[k];
  }
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd, encoding: 'utf-8', env });
  assert.equal(res.status, 0, `child failed: ${res.stderr}`);
  return { values: JSON.parse(res.stdout), stderr: res.stderr };
}

function layeredFixture({ wtEnv = 'ENV_PROBE=wt-own\nWT_ONLY=wt-only-value\n' } = {}) {
  const f = makeFixture({ worktree: 'nested' });
  fs.writeFileSync(f.strayEnv, 'ENV_PROBE=stray-outside-repo\nSTRAY_ONLY=stray-value\n');
  fs.writeFileSync(f.repoEnvPath, 'ENV_PROBE=repo-own\nMAIN_ONLY=main-only-value\nAUDIT_DB_URL=postgres://main-dsn\n');
  const wtEnvPath = path.join(f.wt, '.env');
  if (wtEnv !== null) fs.writeFileSync(wtEnvPath, wtEnv);
  return { ...f, wtEnvPath, home: path.join(f.base, 'home') };
}

const KEYS = ['ENV_PROBE', 'WT_ONLY', 'MAIN_ONLY', 'STRAY_ONLY', 'AUDIT_DB_URL'];

describe('worktree .env layered over the main checkout .env', () => {
  it('a one-key worktree .env still sees every other main key, and the worktree wins', () => {
    const f = layeredFixture();
    const { values, stderr } = loadKeysFrom(f.wt, KEYS, { home: f.home });
    assert.equal(values.ENV_PROBE, 'wt-own', 'the worktree key must win');
    assert.equal(values.WT_ONLY, 'wt-only-value');
    assert.equal(values.MAIN_ONLY, 'main-only-value', 'the main .env must fill the gaps');
    assert.equal(values.AUDIT_DB_URL, 'postgres://main-dsn');
    assert.equal(values.STRAY_ONLY, null, 'a .env ABOVE the repo root must stay unreachable');
    assert.match(stderr, /worktree \.env layered over the MAIN checkout's \.env/);
    assert.match(stderr, /overrides 1 main key\(s\): ENV_PROBE;/);
    assert.match(stderr, /every other main key now fills the gaps/);
    for (const value of ['wt-own', 'repo-own', 'main-only-value', 'postgres://main-dsn']) {
      assert.ok(!stderr.includes(value), `the notice printed a value: ${value}`);
    }
  });

  it('negative control: an operator pin to the worktree file is single-file and loses the main keys', () => {
    const f = layeredFixture();
    const { values } = loadKeysFrom(f.wt, KEYS, { home: f.home, extraEnv: { DOTENV_CONFIG_PATH: f.wtEnvPath } });
    assert.equal(values.ENV_PROBE, 'wt-own');
    assert.equal(values.MAIN_ONLY, null, 'an operator pin must load exactly one file');
  });

  it('an EMPTY DSN in the worktree .env still blocks the main DSN (the air-gap signal)', () => {
    const f = layeredFixture({ wtEnv: 'AUDIT_DB_URL=\n' });
    const { values } = loadKeysFrom(f.wt, KEYS, { home: f.home });
    assert.equal(values.AUDIT_DB_URL, '', 'an explicitly blank DSN must win over the main one');
    assert.equal(values.MAIN_ONLY, 'main-only-value');
  });

  it('child protocol: a loader-created pin from a main-checkout parent re-discovers from the child cwd', () => {
    const f = layeredFixture();
    const { values } = loadKeysFrom(f.wt, KEYS, {
      home: f.home, extraEnv: { DOTENV_CONFIG_PATH: f.repoEnvPath, _AUDIT_LOOP_ENV_PINNED: f.repoEnvPath },
    });
    assert.equal(values.WT_ONLY, 'wt-only-value', 'a parent\'s own pin must not hide the child\'s worktree .env');
  });

  it('child protocol: the same pin WITHOUT the sentinel is an operator pin (one file)', () => {
    const f = layeredFixture();
    const { values } = loadKeysFrom(f.wt, KEYS, { home: f.home, extraEnv: { DOTENV_CONFIG_PATH: f.repoEnvPath } });
    assert.equal(values.WT_ONLY, null);
    assert.equal(values.MAIN_ONLY, 'main-only-value');
  });

  it('child protocol: a child that REPLACES an inherited pin loads exactly the new file', () => {
    const f = layeredFixture();
    const explicit = path.join(f.base, 'explicit.env');
    fs.writeFileSync(explicit, 'ENV_PROBE=explicit-override\n');
    const { values } = loadKeysFrom(f.wt, KEYS, {
      home: f.home, extraEnv: { DOTENV_CONFIG_PATH: explicit, _AUDIT_LOOP_ENV_PINNED: f.repoEnvPath },
    });
    assert.equal(values.ENV_PROBE, 'explicit-override');
    assert.equal(values.MAIN_ONLY, null, 'an inherited sentinel must not attach the main .env to a pin it did not write');
    assert.equal(values.WT_ONLY, null);
  });

  it('an unreadable worktree layer is said out loud (path + code, no value) and the main keys still load', () => {
    const f = layeredFixture({ wtEnv: null });
    fs.mkdirSync(f.wtEnvPath); // a directory named .env: discovery sees it, the read fails with EISDIR
    const { values, stderr } = loadKeysFrom(f.wt, KEYS, { home: f.home });
    assert.match(stderr, /\[env\] \.env layer unreadable \(E[A-Z]+\): .*\.env — its keys are NOT loaded/);
    assert.equal(values.MAIN_ONLY, 'main-only-value');
  });

  it('the doctor view reads the same stack, file by file', async () => {
    const f = layeredFixture();
    const { readEnvLayers } = await import('../scripts/lib/load-shared-env.mjs');
    const r = readEnvLayers(f.wt, { inherited: {}, sharedPath: path.join(f.base, 'no-shared.env') });
    assert.equal(r.localFiles.length, 2);
    samePath(r.localFiles[0].path, f.wtEnvPath);
    samePath(r.localFiles[1].path, f.repoEnvPath);
    assert.equal(r.env.ENV_PROBE, 'wt-own');
    assert.equal(r.env.MAIN_ONLY, 'main-only-value');
  });
});

describe('layering: cross-checkout children and the DB bundle', () => {
  it('a child in ANOTHER checkout drops the parent\'s untouched file values and loads its own', async () => {
    const { injectionDigest } = await import('../scripts/lib/load-shared-env.mjs');
    const f = layeredFixture({ wtEnv: 'MAIN_ONLY=wt-b-own-value\n' });
    const parentTop = path.join(f.base, 'other-wt', '.env');
    const record = JSON.stringify({ MAIN_ONLY: { d: injectionDigest('main-only-value'), o: 'local', f: f.repoEnvPath } });
    const { values } = loadKeysFrom(f.wt, KEYS, { home: f.home, extraEnv: {
      DOTENV_CONFIG_PATH: parentTop, _AUDIT_LOOP_ENV_PINNED: parentTop, _AUDIT_LOOP_ENV_INJECTED: record, MAIN_ONLY: 'main-only-value',
    } });
    assert.equal(values.MAIN_ONLY, 'wt-b-own-value', 'a parent\'s file value outranked this checkout\'s own file');
  });

  it('negative control: a value the LAUNCHER re-set (digest changed) is a real override and stays', async () => {
    const { injectionDigest } = await import('../scripts/lib/load-shared-env.mjs');
    const f = layeredFixture({ wtEnv: 'MAIN_ONLY=wt-b-own-value\n' });
    const parentTop = path.join(f.base, 'other-wt', '.env');
    const record = JSON.stringify({ MAIN_ONLY: { d: injectionDigest('main-only-value'), o: 'local', f: f.repoEnvPath } });
    const { values } = loadKeysFrom(f.wt, KEYS, { home: f.home, extraEnv: {
      DOTENV_CONFIG_PATH: parentTop, _AUDIT_LOOP_ENV_PINNED: parentTop, _AUDIT_LOOP_ENV_INJECTED: record, MAIN_ONLY: 'launcher-set-value',
    } });
    assert.equal(values.MAIN_ONLY, 'launcher-set-value');
  });

  it('the DB group comes whole from the worktree when it names a DSN (no main SSL mode attached)', () => {
    const f = layeredFixture({ wtEnv: 'AUDIT_DB_URL=postgres://wt-dsn\n' });
    fs.writeFileSync(f.repoEnvPath, 'AUDIT_DB_URL=postgres://main-dsn\nAUDIT_DB_SSL_MODE=require\nMAIN_ONLY=main-only-value\n');
    const { values } = loadKeysFrom(f.wt, ['AUDIT_DB_URL', 'AUDIT_DB_SSL_MODE', 'MAIN_ONLY'], { home: f.home });
    assert.equal(values.AUDIT_DB_URL, 'postgres://wt-dsn');
    assert.equal(values.AUDIT_DB_SSL_MODE, null, 'the main SSL mode was paired with the worktree DSN');
    assert.equal(values.MAIN_ONLY, 'main-only-value', 'non-DB keys still fill the gaps');
  });

  it('a BLANK worktree DSN also blocks the main file\'s other DSN spelling', () => {
    const f = layeredFixture({ wtEnv: 'AUDIT_DB_URL=\n' });
    fs.writeFileSync(f.repoEnvPath, 'AUDIT_POSTGRES_URL=postgres://main-alias\n');
    const { values } = loadKeysFrom(f.wt, ['AUDIT_DB_URL', 'AUDIT_POSTGRES_URL'], { home: f.home });
    assert.equal(values.AUDIT_DB_URL, '');
    assert.equal(values.AUDIT_POSTGRES_URL, null);
  });

  it('negative control: with no DSN in the worktree the main DB group arrives whole', () => {
    const f = layeredFixture({ wtEnv: 'WT_ONLY=x\n' });
    fs.writeFileSync(f.repoEnvPath, 'AUDIT_DB_URL=postgres://main-dsn\nAUDIT_DB_SSL_MODE=require\n');
    const { values } = loadKeysFrom(f.wt, ['AUDIT_DB_URL', 'AUDIT_DB_SSL_MODE'], { home: f.home });
    assert.deepEqual(values, { AUDIT_DB_URL: 'postgres://main-dsn', AUDIT_DB_SSL_MODE: 'require' });
  });
});

describe('a child recomposes its own environment', () => {
  it('a child in a checkout with NO .env drops the parent\'s untouched file values', async () => {
    const { injectionDigest } = await import('../scripts/lib/load-shared-env.mjs');
    const f = makeFixture({ repoEnv: false, stray: false });
    const parentFile = path.join(f.base, 'parent', '.env');
    const record = JSON.stringify({ PARENT_ONLY: { d: injectionDigest('parent-value'), o: 'local', f: parentFile } });
    const { values } = loadKeysFrom(f.main, ['PARENT_ONLY', 'DOTENV_CONFIG_PATH'], { home: path.join(f.base, 'home'), extraEnv: {
      DOTENV_CONFIG_PATH: parentFile, _AUDIT_LOOP_ENV_PINNED: parentFile, _AUDIT_LOOP_ENV_INJECTED: record, PARENT_ONLY: 'parent-value',
    } });
    assert.equal(values.PARENT_ONLY, null, 'a parent file value survived into a checkout that has no .env');
    assert.equal(values.DOTENV_CONFIG_PATH, null, 'the parent\'s loader-created pin outlived its stack');
  });

  it('a child\'s own local value beats a value the parent took from the SHARED file', async () => {
    const { injectionDigest } = await import('../scripts/lib/load-shared-env.mjs');
    const f = layeredFixture({ wtEnv: 'AUDIT_DB_URL=\n' });
    const record = JSON.stringify({ AUDIT_DB_URL: { d: injectionDigest('postgres://shared-dsn'), o: 'shared', f: '/home/.audit-loop.env' } });
    const { values } = loadKeysFrom(f.wt, ['AUDIT_DB_URL'], { home: f.home, extraEnv: {
      _AUDIT_LOOP_ENV_INJECTED: record, AUDIT_DB_URL: 'postgres://shared-dsn',
    } });
    assert.equal(values.AUDIT_DB_URL, '', 'the child\'s blank local DSN (air gap) lost to the parent\'s shared one');
  });

  it('a malformed AUDIT_ROUTE line in a layer is recorded as a layer error (audits refuse it)', () => {
    const f = layeredFixture({ wtEnv: 'AUDIT_ROUTE direct\n' });
    const { stderr } = loadKeysFrom(f.wt, ['AUDIT_ROUTE'], { home: f.home });
    assert.match(stderr, /\.env layer has a malformed AUDIT_ROUTE line/);
  });
});

describe('the malformed-AUDIT_ROUTE check fails CLOSED on ambiguity', () => {
  it('a multiline value whose content line starts with the token, and no real declaration, is refused (named file)', () => {
    const f = layeredFixture({ wtEnv: 'DESCRIPTION="first line\nAUDIT_ROUTE direct\nlast line"\nWT_ONLY=x\n' });
    const { stderr } = loadKeysFrom(f.wt, ['WT_ONLY'], { home: f.home });
    assert.match(stderr, /has a malformed AUDIT_ROUTE line/);
  });
  it('negative control: a plain AUDIT_ROUTE=direct layer loads, unrefused', () => {
    const f = layeredFixture({ wtEnv: 'AUDIT_ROUTE=direct\n' });
    const { values, stderr } = loadKeysFrom(f.wt, ['AUDIT_ROUTE'], { home: f.home });
    assert.doesNotMatch(stderr, /malformed AUDIT_ROUTE/);
    assert.equal(values.AUDIT_ROUTE, 'direct');
  });
});

describe('launch environment and the layered DB bundle', () => {
  it('a launch DSN never gets the MAIN checkout\'s SSL mode through the underlay', () => {
    const f = layeredFixture({ wtEnv: 'WT_ONLY=x\n' });
    fs.writeFileSync(f.repoEnvPath, 'AUDIT_DB_SSL_MODE=require\nMAIN_ONLY=main-only-value\n');
    const { values } = loadKeysFrom(f.wt, ['AUDIT_DB_URL', 'AUDIT_DB_SSL_MODE', 'MAIN_ONLY'], { home: f.home, extraEnv: { AUDIT_DB_URL: 'postgres://launch' } });
    assert.equal(values.AUDIT_DB_URL, 'postgres://launch');
    assert.equal(values.AUDIT_DB_SSL_MODE, null, 'the underlay paired its SSL mode with a launch DSN');
    assert.equal(values.MAIN_ONLY, 'main-only-value');
  });

  it('negative control: the TOP file still pairs with a launch DSN, exactly as a lone .env always did', () => {
    const f = layeredFixture({ wtEnv: 'AUDIT_DB_SSL_MODE=disable\n' });
    const { values } = loadKeysFrom(f.wt, ['AUDIT_DB_SSL_MODE'], { home: f.home, extraEnv: { AUDIT_DB_URL: 'postgres://launch' } });
    assert.equal(values.AUDIT_DB_SSL_MODE, 'disable');
  });

  it('AUDIT_LOOP_ENV_KEEP_INHERITED=1 keeps a parent value the launcher re-set to the same bytes', async () => {
    const { injectionDigest } = await import('../scripts/lib/load-shared-env.mjs');
    const f = layeredFixture({ wtEnv: 'MAIN_ONLY=wt-b-own-value\n' });
    const record = JSON.stringify({ MAIN_ONLY: { d: injectionDigest('main-only-value'), o: 'local', f: f.repoEnvPath } });
    const base = { _AUDIT_LOOP_ENV_INJECTED: record, MAIN_ONLY: 'main-only-value' };
    assert.equal(loadKeysFrom(f.wt, ['MAIN_ONLY'], { home: f.home, extraEnv: base }).values.MAIN_ONLY, 'wt-b-own-value', 'control: dropped by default');
    assert.equal(loadKeysFrom(f.wt, ['MAIN_ONLY'], { home: f.home, extraEnv: { ...base, AUDIT_LOOP_ENV_KEEP_INHERITED: '1' } }).values.MAIN_ONLY, 'main-only-value');
  });
});

describe('hasMalformedAuditRoute: per line, fail closed', () => {
  const check = async (raw) => {
    const { hasMalformedAuditRoute } = await import('../scripts/lib/load-shared-env.mjs');
    return hasMalformedAuditRoute(raw);
  };
  it('a valid declaration does not mask a later ignored one; Unicode whitespace is whitespace', async () => {
    assert.equal(await check('AUDIT_ROUTE=direct\nAUDIT_ROUTE azure\n'), true);
    assert.equal(await check('AUDIT_ROUTE=azure\nAUDIT_ROUTE direct\n'), true);
    assert.equal(await check(' AUDIT_ROUTE direct\n'), true);
    assert.equal(await check('export AUDIT_ROUTE direct\n'), true);
  });
  it('flags a declaration dotenv did not take — whatever surrounds it', async () => {
    assert.equal(await check('AUDIT_ROUTE direct\n'), true);
    assert.equal(await check('NOTE="AUDIT_ROUTE direct"\nAUDIT_ROUTE direct\n'), true);
    assert.equal(await check('NOTE="unterminated\nAUDIT_ROUTE direct\n'), true);
    assert.equal(await check('export AUDIT_ROUTE direct\n'), true);
  });
  it('passes every syntax dotenv accepts, and other keys that share the prefix', async () => {
    assert.equal(await check('AUDIT_ROUTE=direct\n'), false);
    assert.equal(await check('AUDIT_ROUTE: direct\n'), false);
    assert.equal(await check('AUDIT_ROUTE_NOTE=x\nAUDIT_ROUTE-NOTE=y\nAUDIT_ROUTE.NOTE=z\n'), false);
    assert.equal(await check('NOTE=x\n'), false, 'negative control: no AUDIT_ROUTE line at all');
  });
});

describe('composeLocalEnvStack keeps keys named like Object.prototype members', () => {
  it('constructor / toString are ordinary keys', async () => {
    const { composeLocalEnvStack } = await import('../scripts/lib/shared-cloud-config.mjs');
    assert.deepEqual(composeLocalEnvStack([{ constructor: 'a' }, { toString: 'b' }]), { constructor: 'a', toString: 'b' });
  });
});
