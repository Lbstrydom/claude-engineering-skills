/**
 * @fileoverview Diagnostics for flake a64c1d9e0b7f (CI only, cause unknown): a sync aborts because the SOURCE checkout reads as
 * shallow mid-run. The next occurrence must name the writer of `.git/shallow`, so the file is described at the instant the probe
 * says "true" and the failing test adds what only a test may print (commit subjects, running git processes). No behaviour change.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { createPriorUpstreamResolver } from '../scripts/lib/sync-divergence.mjs';
import { shallowReport, summariseGitProcess } from './helpers/shallow-diagnostics.mjs';
import { git } from './helpers/consumer-fixture.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
let tmp; let oid;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ces-shallow-diag-')));
  git(['init', '--initial-branch=main'], tmp);
  git(['config', 'user.email', 't@example.invalid'], tmp);
  git(['config', 'user.name', 'T'], tmp);
  git(['commit', '--allow-empty', '-m', 'writer-fixture subject', '--no-gpg-sign'], tmp);
  oid = String(git(['rev-parse', 'HEAD'], tmp)).trim();
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

const shallowPath = () => path.join(tmp, '.git', 'shallow');
const probe = () => {
  const r = createPriorUpstreamResolver({ sourceRoot: tmp });
  r.matches('p', sha('x'));
  return r.stats.shallowProbe;
};

describe('the probe records the shallow file at the instant it says shallow', () => {
  test('oids, size and age are recorded; no path is', () => {
    fs.writeFileSync(shallowPath(), `${oid}\n`);
    try {
      const p = probe();
      assert.equal(p.stdout, 'true');
      assert.equal(p.shallowFile.exists, true);
      assert.equal(p.shallowFile.total, 1);
      assert.deepEqual(p.shallowFile.oids, [oid]);
      assert.ok(Number.isFinite(p.shallowFile.ageMs) && typeof p.shallowFile.mtime === 'string');
      assert.ok(!JSON.stringify(p).includes(path.basename(tmp)), 'the checkout path must never be retained');
    } finally { fs.rmSync(shallowPath(), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  test('a complete repository records nothing extra (negative control)', () => {
    const p = probe();
    assert.equal(p.stdout, 'false');
    assert.equal('shallowFile' in p, false);
  });

  test('"true" with no readable file is said, not invented', () => {
    const fake = (args) => (args.includes('--is-shallow-repository')
      ? { status: 0, stdout: Buffer.from('true\n') }
      : { status: 0, stdout: Buffer.from('.git/shallow\n') });
    const r = createPriorUpstreamResolver({ sourceRoot: tmp, git: fake });
    r.matches('p', sha('x'));
    assert.deepEqual(r.stats.shallowProbe.shallowFile, { exists: false });
  });
});

describe('shallowReport: the test-side half', () => {
  test('names the commit subject behind each shallow oid', () => {
    fs.writeFileSync(shallowPath(), `${oid}\n`);
    try {
      const out = shallowReport(tmp, 'history-incomplete');
      assert.match(out, /writer-fixture subject/);
      assert.match(out, /git processes/);
    } finally { fs.rmSync(shallowPath(), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  test('reports the oids captured at the probe even when the file is already gone', () => {
    const out = shallowReport(tmp, `history-incomplete "oids":["${oid}"]`);
    assert.match(out, /captured at the probe/);
    assert.match(out, /writer-fixture subject/);
  });

  test('a process line keeps the subcommand and option names, never a URL, header or value', () => {
    const s = summariseGitProcess('  12 3 4 /usr/bin/git -c http.extraHeader=AUTHORIZATION:basic-SECRET fetch --depth=1 https://x:TOKEN@host/r.git main');
    assert.equal(s, '12 3 4s git -c fetch --depth');
    assert.equal(summariseGitProcess('  12 3 4 /usr/bin/node git.mjs'), null);
  });

  test('is empty when the run never mentions shallowness', () => {
    assert.equal(shallowReport(tmp, 'all fine'), '');
  });
});
