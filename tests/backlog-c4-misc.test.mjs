/**
 * @fileoverview Backlog C4, misc CLI and lib rows: each test names the debt row it pins.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { resolveSpawnTarget } from '../scripts/lib/spawn-target.mjs';
import { repoScopeLabels } from '../scripts/lib/population.mjs';
import { runFrictionLog } from '../scripts/friction-log.mjs';
import { runProbe } from '../scripts/lib/azure/route-doctor.mjs';
import { defaultFingerprint } from '../scripts/lib/final-review/batching.mjs';
import { quoteForDisplay } from '../scripts/lib/final-review/providers.mjs';
import { scanForLeaks } from '../scripts/lib/telemetry-export/redact.mjs';
import { ensureDir } from '../scripts/lib/cli-io.mjs';
import { atomicWriteFileSync } from '../scripts/lib/file-io.mjs';
import { valuesAfterFlag } from '../scripts/ux-lock-run.mjs';
import { applyRotation } from '../scripts/rotate-status-log.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'c4-'));

/** Symlinks need a privilege on some Windows installs; CI (Linux) always runs these. */
function trySymlink(t, target, link) {
  try { fs.symlinkSync(target, link); return true; } catch (e) {
    if (e.code !== 'EPERM') throw e;
    t.skip('symlinks not permitted on this host');
    return false;
  }
}

describe('2ea04bec: resolveSpawnTarget keeps the executable PATH selects', () => {
  const have = new Set([
    'C:\\a\\npm.exe',
    'C:\\b\\npm.cmd',
    'C:\\b\\node_modules\\npm\\bin\\npm-cli.js',
  ]);
  const opts = { platform: 'win32', execPath: 'C:\\node\\node.exe', exists: (p) => have.has(p) };
  it('an earlier npm.exe beats a later npm.cmd', () => {
    assert.equal(resolveSpawnTarget({ cmd: 'npm', pathEnv: 'C:\\a;C:\\b', ...opts }).rewritten, false);
  });
  it('the shim still wins when it comes first', () => {
    assert.equal(resolveSpawnTarget({ cmd: 'npm', pathEnv: 'C:\\b;C:\\a', ...opts }).rewritten, true);
  });
});

describe('699b680d: a generated sibling-<n> label never takes a registered alias', () => {
  it('keeps both identities', () => {
    const registered = path.resolve('/repos/registered');
    const labels = repoScopeLabels(
      [{ uuid: 'me' }, { uuid: 'anon', path: path.resolve('/repos/anon') }, { uuid: 'reg', path: registered }],
      [{ alias: 'sibling-1', path: registered }],
    );
    assert.equal(labels.length, 3);
    assert.equal(new Set(labels).size, 3);
  });
});

describe('5577d06a: a store that throws before the insert still captures the note locally', () => {
  it('falls back', async () => {
    const dir = tmp();
    const before = process.cwd();
    process.chdir(dir);
    try {
      const learningStore = { isCloudEnabled: async () => { throw new Error('boom'); } };
      const r = await runFrictionLog(['--repo', 'x', 'note'], { learningStore });
      assert.equal(r.ok, true);
      assert.equal(r.cloud, false);
      const row = JSON.parse(fs.readFileSync(path.join(dir, '.audit', 'friction-log.jsonl'), 'utf8'));
      assert.equal(row.cloudError, 'boom');
    } finally {
      process.chdir(before);
    }
  });
});

describe('5655646c: context-staleness names a git it cannot run', () => {
  it('exits non-zero instead of reporting missing history', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# x\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'path'));
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/context-staleness.mjs'), '--json', '--agents-only'],
      { cwd: dir, env: { ...env, PATH: dir }, encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /git/i);
  });
});

describe('20e96a06: probe detail is redacted', () => {
  it('never carries a key the provider echoed', async () => {
    const key = `sk-proj-${'A1b2C3d4'.repeat(6)}`;
    const r = await runProbe(async () => { throw new Error(`bad key ${key}`); });
    assert.equal(r.outcome, 'failed');
    assert.ok(!r.detail.includes(key), r.detail);
  });
});

describe('398d3d14: fingerprinting never follows a symlink or reads a non-regular file', () => {
  const deps = (stat) => ({
    lstat: () => stat,
    readlink: () => '/dev/zero',
    read: () => { throw new Error('the target was read'); },
  });
  it('fingerprints the link itself', () => {
    const fp = defaultFingerprint('x', deps({ isSymbolicLink: () => true, isFile: () => false }));
    assert.match(fp, /^link:[0-9a-f]{64}$/);
  });
  it('refuses a device', () => {
    assert.throws(() => defaultFingerprint('x', deps({ isSymbolicLink: () => false, isFile: () => false })),
      /cannot fingerprint/);
  });
  it('still reads absent and regular files', () => {
    const file = path.join(tmp(), 'f');
    assert.equal(defaultFingerprint(file), 'absent');
    fs.writeFileSync(file, 'x');
    assert.match(defaultFingerprint(file), /^[0-9a-f]{64}$/);
  });
});

describe('6279e863: a suggested path carries no prose inside the command', () => {
  it('quotes an apostrophe for both shells', () => {
    assert.equal(quoteForDisplay("o'brien/x.mjs"), '"o\'brien/x.mjs"');
  });
  it('follows the host shell when double quotes would expand', () => {
    assert.equal(quoteForDisplay("o'b$/x.mjs", 'win32'), "'o''b$/x.mjs'");
    assert.equal(quoteForDisplay("o'b$/x.mjs", 'linux'), "'o'\\''b$/x.mjs'");
  });
});

describe('20125b95: a non-ASCII hostname is screened', () => {
  for (const host of ['数据库.公司', 'bücher.example', 'xn--fsqu00a.xn--55qx5d']) {
    it(host, () => assert.ok(scanForLeaks(`see ${host} now`, { prose: true }).categories.includes('hostname')));
  }
  it('plain non-ASCII prose stays clean', () => {
    assert.equal(scanForLeaks('Größe passt. Überall gut.', { prose: true }).clean, true);
  });
});

describe('5842c03a: ux-lock-run fail() drains stdout before exiting', () => {
  it('delivers the envelope through a slow pipe', () => {
    const preload = path.join(tmp(), 'slow-stdout.mjs');
    fs.writeFileSync(preload, `
const real = process.stdout.write.bind(process.stdout);
let pending = 0;
Object.defineProperty(process.stdout, 'writableLength', { get: () => pending });
process.stdout.write = (chunk) => {
  pending += chunk.length;
  setTimeout(() => { real(chunk); pending = 0; process.stdout.emit('drain'); }, 50);
  return false;
};
`);
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(root, 'scripts/ux-lock-run.mjs'), 'spec'],
      { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(JSON.parse(r.stdout).error.code, 'BAD_INPUT');
  });
});

describe('d1c2608a: a repeated flag refuses a flag-shaped value like a single one', () => {
  it('skips it', () => {
    assert.deepEqual(valuesAfterFlag(['--alias', '--strict-selectors', '--alias', 'a=b'], '--alias'), ['a=b']);
  });
});

describe('dd3b74a4: rotation refuses a status.md that moved after the proof', () => {
  it('writes nothing', () => {
    const repo = tmp();
    fs.writeFileSync(path.join(repo, 'status.md'), 'changed\n');
    const r = applyRotation({ repo, archives: [{ month: '2026-08', path: 'docs/status/2026-08.md', body: '## a\n' }], rootBody: 'new\n', original: 'old\n' });
    assert.equal(r.ok, false);
    assert.equal(r.stale, true);
    assert.equal(fs.readFileSync(path.join(repo, 'status.md'), 'utf8'), 'changed\n');
    assert.equal(fs.existsSync(path.join(repo, 'docs/status/2026-08.md')), false);
  });
});

describe('d3b919eb: ensureDir refuses a file in the way', () => {
  it('throws', () => {
    const file = path.join(tmp(), 'f');
    fs.writeFileSync(file, 'x');
    assert.throws(() => ensureDir(file), /EEXIST|ENOTDIR/);
  });
});

describe('f9104cf5: atomic write follows a dangling symlink', () => {
  it('creates the target and keeps the link', (t) => {
    const dir = tmp();
    const target = path.join(dir, 'real', 'env');
    const link = path.join(dir, 'link');
    if (!trySymlink(t, target, link)) return;
    atomicWriteFileSync(link, 'v');
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'v');
  });
});
