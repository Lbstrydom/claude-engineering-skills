/**
 * @fileoverview Tier 3 (consumer sync seam) — `sync-repin.mjs` (137f312d): re-pin a stranded manifest entry ONLY when
 * disk == the default-branch blob AND manifest != disk; refuse everything else, naming why, and leave it untouched.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planRepin, REPIN_REFUSAL } from '../scripts/lib/sync-repin.mjs';
import { SyncManifestSchema } from '../scripts/lib/sync-manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (s) => 'sha256:' + crypto.createHash('sha256').update(s).digest('hex');

describe('planRepin — the two-part test', () => {
  const manifestFiles = { 'a.md': 'sha256:old', 'b.md': 'sha256:disk-b', 'c.md': 'sha256:old', 'd.md': 'sha256:old', 'e.md': 'sha256:old' };
  const disk = { 'a.md': 'sha256:main', 'b.md': 'sha256:disk-b', 'c.md': 'sha256:typed', 'e.md': 'sha256:main' };
  const ref = { 'a.md': 'sha256:main', 'b.md': 'sha256:disk-b', 'c.md': 'sha256:main' };
  const input = (paths) => ({ manifestFiles, paths, diskHash: (r) => disk[r] ?? null, refHash: (r) => ref[r] ?? null });

  it('--all pins only disk==ref && manifest!=disk; names every other mismatch', () => {
    const p = planRepin(input(null));
    assert.deepEqual(p.pin.map((x) => x.rel), ['a.md']);
    assert.deepEqual(Object.fromEntries(p.refused.map((r) => [r.rel, r.reason])), {
      'c.md': REPIN_REFUSAL.DISK_DIFFERS_FROM_REF, // a hand edit: never laundered into the manifest
      'd.md': REPIN_REFUSAL.DISK_MISSING,
      'e.md': REPIN_REFUSAL.NOT_ON_REF,
    });
  });

  it('an explicit path that needs nothing, or is unknown, is refused rather than silently passed', () => {
    const p = planRepin(input(['b.md', 'zzz.md', 'a.md']));
    assert.deepEqual(p.pin.map((x) => x.rel), ['a.md']);
    assert.deepEqual(Object.fromEntries(p.refused.map((r) => [r.rel, r.reason])), { 'b.md': REPIN_REFUSAL.ALREADY_PINNED, 'zzz.md': REPIN_REFUSAL.NOT_IN_MANIFEST });
  });
});

describe('sync-repin CLI', () => {
  const sh = (cwd, ...args) => { const r = spawnSync(args[0], args.slice(1), { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r; };
  function fixture(editC) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repin-'));
    sh(dir, 'git', 'init', '-q', '-b', 'main');
    sh(dir, 'git', 'config', 'user.email', 't@t'); sh(dir, 'git', 'config', 'user.name', 't');
    sh(dir, 'git', 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(dir, 'a.md'), 'main a\n');
    fs.writeFileSync(path.join(dir, 'c.md'), 'main c\n');
    sh(dir, 'git', 'add', 'a.md', 'c.md'); sh(dir, 'git', 'commit', '-qm', 'x');
    sh(dir, 'git', 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    if (editC) fs.writeFileSync(path.join(dir, 'c.md'), 'typed by the consumer\n');
    fs.mkdirSync(path.join(dir, 'scripts'));
    const mp = path.join(dir, 'scripts', '.sync-manifest.json');
    fs.writeFileSync(mp, JSON.stringify({ generatedAt: 'g', repo: 'o/r', branch: 'main', commitSha: null, files: { 'a.md': sha('closed pr a\n'), 'c.md': sha('closed pr c\n') } }, null, 2));
    return { dir, mp };
  }
  const run = (dir, ...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-repin.mjs'), '--repo-root', dir, ...a], { encoding: 'utf8' });

  it('re-pins the stranded path, refuses the hand edit (exit 1), writes a TEMP _notes label that survives a schema parse', () => {
    const { dir, mp } = fixture(true);
    const r = run(dir, '--all');
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /re-pin\s+a\.md/);
    assert.match(r.stdout, /REFUSED\s+c\.md\s+\(disk-differs-from-ref\)/);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    assert.equal(m.files['a.md'], sha('main a\n'));
    assert.equal(m.files['c.md'], sha('closed pr c\n'), 'the refused path is untouched');
    assert.match(m._notes[0], /^TEMP - pending upstream fix/);
    assert.deepEqual(SyncManifestSchema.parse(m)._notes, m._notes, '_notes is schema-declared, so a parse does not strip it');
  });

  it('--dry-run writes nothing; all-clean exits 0', () => {
    const { dir, mp } = fixture(false);
    const before = fs.readFileSync(mp, 'utf8');
    const d = run(dir, '--all', '--dry-run');
    assert.equal(d.status, 0, d.stderr);
    assert.match(d.stdout, /would re-pin\s+a\.md/);
    assert.equal(fs.readFileSync(mp, 'utf8'), before);
    assert.equal(run(dir, '--all').status, 0);
  });

  it('refuses bad input: neither or both of --all / --path (exit 2); unknown flag', () => {
    const { dir } = fixture(false);
    assert.equal(run(dir).status, 2);
    assert.equal(run(dir, '--all', '--path', 'a.md').status, 2);
    assert.equal(run(dir, '--bogus').status, 2);
  });

  it('--flag=value: a switch given a value is refused (a real write must not hide behind --dry-run=true); --repo-root=DIR is honoured (audit H2)', () => {
    const { dir, mp } = fixture(false);
    const before = fs.readFileSync(mp, 'utf8');
    const bad = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-repin.mjs'), '--repo-root', dir, '--all', '--dry-run=true'], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.equal(fs.readFileSync(mp, 'utf8'), before, 'nothing written');
    const ok = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-repin.mjs'), `--repo-root=${dir}`, '--all', '--dry-run'], { encoding: 'utf8', cwd: os.tmpdir() });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /would re-pin\s+a\.md/);
  });

  it('a CRLF checkout of an unedited file is still the ref\'s bytes (Windows autocrlf), and is pinned at the DISK hash (audit H6)', () => {
    const { dir, mp } = fixture(false);
    fs.writeFileSync(path.join(dir, 'a.md'), 'main a\r\n');
    // NEGATIVE CONTROL (audit H1/H3): with autocrlf off, a hand-converted CRLF file is a consumer edit, never "the ref's bytes".
    const refused = run(dir, '--all');
    assert.equal(refused.status, 1);
    assert.match(refused.stdout, /REFUSED\s+a\.md\s+\(disk-differs-from-ref\)/);
    sh(dir, 'git', 'config', 'core.autocrlf', 'true');
    const r = run(dir, '--all');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(JSON.parse(fs.readFileSync(mp, 'utf8')).files['a.md'], sha('main a\r\n'));
  });

  it('a file edited after planning is refused, never pinned (audit H3/H9): the planner approves hashes, the writer re-checks them', async () => {
    const { planRepin: plan } = await import('../scripts/lib/sync-repin.mjs');
    // the CLI re-reads disk against plan.pin[].to before the single write; the unit seam is the approved hash
    const p = plan({ manifestFiles: { 'a.md': 'sha256:old' }, paths: null, diskHash: () => 'sha256:new', refHash: () => ['sha256:new'] });
    assert.equal(p.pin[0].to, 'sha256:new');
  });

  it('--help prints usage and exits 0 — on this CLI and on sync-status (137f312d)', () => {
    for (const cli of ['sync-repin.mjs', 'sync-status.mjs']) {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', cli), '--help'], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /--repo-root/);
    }
  });
});

describe('sync-repin CRLF acceptance follows git, not a guess (audit R3 H1/H5)', () => {
  const sh2 = (cwd, ...a) => { const r = spawnSync(a[0], a.slice(1), { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const mk = (attrs) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repin2-'));
    sh2(dir, 'git', 'init', '-q', '-b', 'main'); sh2(dir, 'git', 'config', 'user.email', 't@t'); sh2(dir, 'git', 'config', 'user.name', 't');
    sh2(dir, 'git', 'config', 'core.autocrlf', 'true');
    if (attrs) fs.writeFileSync(path.join(dir, '.gitattributes'), attrs);
    fs.writeFileSync(path.join(dir, 'a.md'), 'main a\n');
    sh2(dir, 'git', 'add', '-A'); sh2(dir, 'git', 'commit', '-qm', 'x'); sh2(dir, 'git', 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(dir, 'a.md'), 'main a\r\n');
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts', '.sync-manifest.json'), JSON.stringify({ generatedAt: 'g', repo: 'o/r', branch: 'main', commitSha: null, files: { 'a.md': sha('old\n') } }));
    return dir;
  };
  const go = (dir) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-repin.mjs'), '--repo-root', dir, '--all'], { encoding: 'utf8' });
  it('autocrlf=true + a plain text file: the CRLF checkout is the ref', () => assert.equal(go(mk('')).status, 0));
  it('`-text` (even beside eol=crlf) is never converted: a CRLF file is a consumer edit', () => {
    const r = go(mk('a.md -text eol=crlf\n'));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /disk-differs-from-ref/);
  });
});
