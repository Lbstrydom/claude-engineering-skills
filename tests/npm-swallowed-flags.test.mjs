/**
 * @fileoverview Tier 3 (consumer sync seam) — a sync flag npm kept for itself must never become a sync of every consumer.
 *
 * SAFETY: no case here may reach a registered consumer even with the guard removed. Every real-CLI run carries a
 * selector that names nothing, a throwaway `--target-path`, or a throwaway `--repo-root`.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from '../scripts/lib/child-process.mjs';
import { findSwallowedNpmFlags, assertNoSwallowedNpmFlags } from '../scripts/lib/npm-swallowed-flags.mjs';
import { KNOWN_FLAGS, VALUE_FLAGS } from '../scripts/lib/sync-argv.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = (name) => path.join(ROOT, 'scripts', name);
const REFUSED = /npm took .+ so this script never received it/;
const NO_SUCH = 'zz-no-such-consumer';

/** The test runner may itself sit under `npm run`, so every npm_* variable is dropped. */
const cleanEnv = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k))),
  ...extra,
});

let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-swallow-'));
  for (const f of ['empty-npmrc', 'empty-global-npmrc']) fs.writeFileSync(path.join(tmp, f), '');
});
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

const ran = (argv, env) => ({ env: { npm_lifecycle_event: 'sync', ...env }, argv: ['node', 'x.mjs', ...argv] });
const flagsOf = (argv, env, known = KNOWN_FLAGS) => findSwallowedNpmFlags(known, ran(argv, env)).map((h) => h.flag);
const keyOf = (flag) => `npm_config_${flag.slice(2).replaceAll('-', '_')}`;

describe('findSwallowedNpmFlags', () => {
  it('sees every flag the sync knows, in each shape npm produces', () => {
    for (const flag of KNOWN_FLAGS) {
      // `--no-x` reaches npm as the negation of `x`: empty value under `x`.
      const env = flag.startsWith('--no-') ? { [`npm_config_${flag.slice(5).replaceAll('-', '_')}`]: '' } : { [keyOf(flag)]: 'true' };
      assert.deepEqual(flagsOf([], env), [flag], flag);
    }
    assert.deepEqual(flagsOf([], { npm_config_target: '' }), ['--target'], '`--target=` is still a swallowed selector');
  });

  it('tells `--merge` from `--no-merge`, which share one npm key', () => {
    const known = ['--merge', '--no-merge'];
    assert.deepEqual(flagsOf([], { npm_config_merge: 'true' }, known), ['--merge']);
    assert.deepEqual(flagsOf([], { npm_config_merge: '' }, known), ['--no-merge']);
  });

  it('passes correct use: flag received, no npm, unrelated settings', () => {
    assert.deepEqual(flagsOf(['--target', 'wine'], {}), []);
    assert.deepEqual(flagsOf([], {}), []);
    assert.deepEqual(flagsOf([], { npm_config_loglevel: 'warn', npm_config_cache: '/c' }), []);
    assert.deepEqual(findSwallowedNpmFlags(KNOWN_FLAGS, { env: { npm_config_target: 'x', npm_config_dry_run: 'true' }, argv: ['node', 'x.mjs'] }), []);
    assert.deepEqual(flagsOf(['--dry-run'], { npm_config_dry_run: 'true' }), [], 'a leaked parent setting the script also received');
    assert.deepEqual(flagsOf(['--', '--dry-run'], { npm_config_dry_run: 'true' }), ['--dry-run'], 'after `--` is not received');
  });

  it('excuses an identical npmrc value, except dry-run, and never a different one', () => {
    const rc = path.join(tmp, 'user-npmrc');
    fs.writeFileSync(rc, '# electron\ntarget = "22.0.0"\ndry-run=true\n');
    const env = { npm_config_userconfig: rc };
    assert.deepEqual(flagsOf([], { ...env, npm_config_target: '22.0.0' }), []);
    assert.deepEqual(flagsOf([], { ...env, npm_config_target: 'wine' }), ['--target']);
    assert.deepEqual(flagsOf([], { ...env, npm_config_dry_run: 'true' }), ['--dry-run']);
  });

  it('prints a command with `--`, pairing a two-word value only when unambiguous', () => {
    const message = (argv, env) => {
      try { assertNoSwallowedNpmFlags(KNOWN_FLAGS, { cli: 'c', valueFlags: VALUE_FLAGS, ...ran(argv, env) }); } catch (e) { return e.message; }
      return '';
    };
    assert.match(message([], { npm_config_target: 'wine' }), /npm run sync -- --target wine\n/);
    assert.match(message(['wine'], { npm_config_target: 'true', npm_config_dry_run: 'true' }), /npm run sync -- --dry-run --target wine\n/);
    assert.match(message(['a', 'b'], { npm_config_target: 'true' }), /npm run sync -- --target VALUE\n/);
    // What the script did receive is replayed: dropping a forwarded `--dry-run` would suggest a real run.
    assert.match(message(['--dry-run'], { npm_config_target: 'wine' }), /npm run sync -- --dry-run --target wine\n/);
    assert.match(message(['--target=wine'], { npm_config_dry_run: 'true' }), /npm run sync -- --target wine --dry-run\n/);
    assert.match(message(['wine', '--no-prompt'], { npm_config_target: 'true' }), /npm run sync -- --no-prompt --target wine\n/);
  });

  it('never prints anything a shell would expand', () => {
    const message = (value) => {
      try { assertNoSwallowedNpmFlags(KNOWN_FLAGS, { cli: 'c', valueFlags: VALUE_FLAGS, ...ran([], { npm_config_target_path: value }) }); } catch (e) { return e.message.split('\n')[2]; }
      return '';
    };
    for (const hostile of ['$(rm x)', '`id`', 'a"; id; "', 'a\nid', '%PATH%', 'x\\', '$env:X']) {
      assert.equal(message(hostile), '    npm run sync -- --target-path VALUE', JSON.stringify(hostile));
    }
    assert.equal(message('C:\\my repo'), '    npm run sync -- --target-path "C:\\my repo"');
  });
});

describe('the writing sync CLIs refuse before acting', () => {
  const cli = (name, args, env) => spawnSync(process.execPath, [script(name), ...args], { encoding: 'utf8', timeout: 60_000, env: cleanEnv({ npm_lifecycle_event: 'x', npm_config_userconfig: path.join(tmp, 'empty-npmrc'), ...env }) });
  const refused = (r) => { assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, REFUSED); };

  it('sync-to-repos', () => {
    refused(cli('sync-to-repos.mjs', ['--target-path', path.join(tmp, 'absent')], { npm_config_target: 'wine' }));
  });
  it('sync-pr', () => refused(cli('sync-pr.mjs', ['--target', NO_SUCH], { npm_config_dry_run: 'true' })));
  it('sync-refresh', () => refused(cli('sync-refresh.mjs', ['--target', NO_SUCH], { npm_config_dry_run: 'true' })));

  it('sync-pr also refuses `--flag=value`, which its readers would drop', () => {
    for (const token of [`--target=${NO_SUCH}`, '--dry-run=true']) {
      const r = cli('sync-pr.mjs', ['--target', NO_SUCH, token], {});
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /is not accepted/);
    }
  });

  it('sync-repin leaves the manifest untouched', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'repin-'));
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.md'), 'main a\n');
    git('add', 'a.md'); git('commit', '-qm', 'x'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.mkdirSync(path.join(dir, 'scripts'));
    const manifest = path.join(dir, 'scripts', '.sync-manifest.json');
    const before = JSON.stringify({ files: { 'a.md': `sha256:${crypto.createHash('sha256').update('old\n').digest('hex')}` } });
    fs.writeFileSync(manifest, before);
    refused(cli('sync-repin.mjs', ['--all', '--repo-root', dir], { npm_config_dry_run: 'true' }));
    assert.equal(fs.readFileSync(manifest, 'utf8'), before);
  });
});

describe('end to end through real `npm run`', () => {
  let pkg, target;
  const npm = (args) => spawnSync(`npm ${args}`, { cwd: pkg, shell: true, encoding: 'utf8', timeout: 120_000, env: cleanEnv({ npm_config_userconfig: path.join(tmp, 'empty-npmrc'), npm_config_globalconfig: path.join(tmp, 'empty-global-npmrc') }) });
  const listing = () => fs.readdirSync(target).sort();

  before(() => {
    pkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    target = fs.mkdtempSync(path.join(tmp, 'target-'));
    execFileSync('git', ['-C', target, 'init', '-q'], { stdio: 'pipe' });
    fs.writeFileSync(path.join(pkg, 'probe.mjs'), [
      `import { assertNoSwallowedNpmFlags } from ${JSON.stringify(pathToFileURL(script('lib/npm-swallowed-flags.mjs')).href)};`,
      `import { KNOWN_FLAGS, VALUE_FLAGS } from ${JSON.stringify(pathToFileURL(script('lib/sync-argv.mjs')).href)};`,
      "try { assertNoSwallowedNpmFlags(KNOWN_FLAGS, { cli: 'probe', valueFlags: VALUE_FLAGS }); console.log('PASSED'); }",
      'catch (e) { console.error(e.message); process.exit(2); }',
    ].join('\n'));
    // The sync refuses to run outside its repo root, and `cd` in an npm script cannot cross Windows drives.
    fs.writeFileSync(path.join(pkg, 'sync.mjs'), [
      "import { spawnSync } from 'node:child_process';",
      `const r = spawnSync(process.execPath, [${JSON.stringify(script('sync-to-repos.mjs'))}, ...process.argv.slice(2)], { cwd: ${JSON.stringify(ROOT)}, stdio: 'inherit', windowsHide: true });`,
      'process.exit(r.status ?? 1);',
    ].join('\n'));
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
      name: 'p', version: '1.0.0',
      scripts: {
        probe: 'node probe.mjs',
        sync: 'node sync.mjs',
        'sync:path': `node sync.mjs --no-prompt --target-path "${target.replaceAll('\\', '/')}"`,
      },
    }));
  });

  it('refuses every flag the sync knows, as npm really passes it', () => {
    const forms = [...KNOWN_FLAGS.map((f) => (VALUE_FLAGS.includes(f) ? `${f}=x` : f)), ...VALUE_FLAGS.map((f) => `${f} x`), '--dry-run=true'];
    for (const form of forms) {
      const r = npm(`run probe ${form}`);
      assert.equal(r.status, 2, `${form}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, REFUSED, form);
    }
  });

  it('keeps a forwarded --dry-run in the suggested command', () => {
    const r = npm('run probe --target=wine -- --dry-run');
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /npm run probe -- --dry-run --target wine/);
  });

  it('passes a plain run and flags given after `--`', () => {
    for (const args of ['run probe', 'run probe -- --target x', 'run probe -- --dry-run --no-prompt']) {
      const r = npm(args);
      assert.match(r.stdout, /PASSED/, `${args}: ${r.stderr}`);
    }
  });

  it('writes nothing when npm swallowed --dry-run from a real sync', () => {
    const r = npm('run sync:path --dry-run');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, REFUSED);
    assert.deepEqual(listing(), ['.git']);
  });

  it('leaves the correct `npm run sync -- --target X` to the parser', () => {
    const r = npm(`run sync -- --target ${NO_SUCH}`);
    assert.doesNotMatch(r.stderr, REFUSED);
    assert.match(r.stderr, /Unknown target/);
  });
});
