import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRerunHint, batchedOutPath, neverShownOf, attachRerunHint, refuseExistingOut } from '../scripts/lib/final-review/rerun-hint.mjs';
import { writeOutput, atomicWriteFileSyncImpl } from '../scripts/lib/file-io.mjs';
import { parseReviewArgs, REVIEW_FLAGS } from '../scripts/lib/final-review/review-args.mjs';

const partial = { state: 'partial', changedNotReceived: [{ path: 'src/a.mjs', outcome: 'budget-omitted' }], changedUnread: [{ path: 'src/b.mjs', outcome: 'head-cut', unread: 12, total: 40 }, { path: '.env', outcome: 'head-cut', unread: 3, total: 3 }] };
const never = () => false;

describe('buildRerunHint (upstream 2c7f5d78)', () => {
  test('null unless coverage is PARTIAL', () => {
    for (const state of ['full', 'none', 'unknown', undefined]) assert.equal(buildRerunHint(['review', 'p.md', 't.json'], { state }, { exists: never }), null);
    assert.equal(buildRerunHint(['review', 'p.md', 't.json'], null), null);
  });

  test('adds --batch and --no-clobber, rewrites --out to a sibling, keeps every other option', () => {
    const h = buildRerunHint(['review', 'p.md', 't.json', '--mode', 'plan', '--round', '2', '--out', '.audit/x-gemini-result.json'], partial, { exists: never });
    assert.deepEqual(h.argv.slice(0, 3), ['node', 'scripts/gemini-review.mjs', 'review']);
    assert.ok(h.argv.includes('--batch') && h.argv.includes('--no-clobber'));
    assert.equal(h.argv[h.argv.indexOf('--out') + 1], '.audit/x-gemini-result-batched.json');
    assert.equal(h.argv[h.argv.indexOf('--round') + 1], '2');
    assert.equal(h.outFile, '.audit/x-gemini-result-batched.json');
  });

  test('a colliding sibling gets a numeric suffix; no --out gets a deterministic default', () => {
    assert.equal(batchedOutPath('r.json', { exists: (p) => p === 'r-batched.json' }), 'r-batched-2.json');
    assert.equal(batchedOutPath(null, { epoch: 7 }), '.audit/final-review-batched-7.json');
    const h = buildRerunHint(['review', 'p.md', 't.json'], partial, { exists: never, epoch: 7 });
    assert.equal(h.argv[h.argv.indexOf('--out') + 1], '.audit/final-review-batched-7.json');
  });

  test('an already-batched or already-no-clobber argv is not duplicated', () => {
    const h = buildRerunHint(['review', 'p', 't', '--batch', '--no-clobber', '--out', 'o.json'], partial, { exists: never });
    assert.equal(h.argv.filter((a) => a === '--batch').length, 1);
    assert.equal(h.argv.filter((a) => a === '--no-clobber').length, 1);
  });

  test('the script it names exists where the tooling is installed: a consumer keeps it under scripts/.claude-skills/', () => {
    // A literal `scripts/gemini-review.mjs` is not rewritten by the sync (it only rewrites a contiguous `node scripts/…`),
    // so the path must come from where this module sits, seen from the caller's directory.
    const cwd = fileURLToPath(new URL('../scripts/lib/', import.meta.url));
    const h = buildRerunHint(['review', 'p.md', 't.json'], partial, { exists: never, epoch: 7, cwd });
    assert.equal(h.argv[1], '../gemini-review.mjs');
    assert.ok(fs.existsSync(path.resolve(cwd, h.argv[1])));
  });

  test('spaces and shell metacharacters survive: the rendered command round-trips through a POSIX shell', () => {
    const nasty = "dir with space/p'l$an`x`.md";
    const h = buildRerunHint(['review', nasty, 't.json', '--out', 'o.json'], partial, { exists: never });
    const r = spawnSync('sh', ['-c', `set -- ${h.command.replace(/^node scripts\/gemini-review.mjs /, '')}; printf '%s\\n' "$@"`], { encoding: 'utf8' });
    const lines = r.stdout.split('\n');
    assert.equal(lines[1], nasty);
  });

  test('neverShown lists the files and counts, and never names a sensitive path', () => {
    const rows = neverShownOf(partial);
    assert.deepEqual(rows.map((r) => r.path), ['src/a.mjs', 'src/b.mjs']);
    assert.equal(rows[1].unread, 12);
  });
});

describe('attachRerunHint keeps stdout untouched', () => {
  test('stamps result._rerun and writes ONLY to stderr', () => {
    const out = []; const err = [];
    const so = process.stdout.write; const se = process.stderr.write;
    process.stdout.write = (s) => { out.push(String(s)); return true; };
    process.stderr.write = (s) => { err.push(String(s)); return true; };
    let r; const result = { _envelope: { codeCoverage: partial } };
    try { r = attachRerunHint(result, { args: ['review', 'p.md', 't.json'], exists: never }); } finally { process.stdout.write = so; process.stderr.write = se; }
    assert.equal(r, true);
    assert.deepEqual(out, []);
    assert.match(err.join(''), /--batch/);
    assert.ok(result._rerun.command.includes('--no-clobber'));
  });
  test('a malformed coverage record is observable: stderr diagnostic plus result._rerunError, verdict untouched', () => {
    const err = []; const se = process.stderr.write;
    process.stderr.write = (s) => { err.push(String(s)); return true; };
    const result = { verdict: 'APPROVE', _envelope: { codeCoverage: { state: 'partial', changedNotReceived: 7 } } };
    let r; try { r = attachRerunHint(result, { args: ['review'], exists: never }); } finally { process.stderr.write = se; }
    assert.equal(r, false);
    assert.match(result._rerunError, /iterable|not/i);
    assert.match(err.join(''), /could not build the --batch rerun hint/);
    assert.equal(result.verdict, 'APPROVE');
  });
  test('a non-PARTIAL result is left alone', () => {
    const result = { _envelope: { codeCoverage: { state: 'full' } } };
    assert.equal(attachRerunHint(result, { args: ['review'] }), false);
    assert.equal('_rerun' in result, false);
  });
});

describe('--no-clobber: running the suggested rerun leaves the original --out intact', () => {
  test('flag is known and parsed', () => {
    assert.ok(REVIEW_FLAGS.includes('--no-clobber'));
    assert.equal(parseReviewArgs(['review', 'p', 't', '--no-clobber']).noClobber, true);
    assert.equal(parseReviewArgs(['review', 'p', 't']).noClobber, false);
  });
  test('an existing target is not replaced; a free one is created; without the flag overwrite is unchanged', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-'));
    try {
      const f = path.join(dir, 'result.json');
      fs.writeFileSync(f, 'ORIGINAL');
      const se = process.stderr.write; const so = console.log;
      process.stderr.write = () => true; console.log = () => {};
      try {
        assert.throws(() => writeOutput({ a: 1 }, f, 'x', { noClobber: true }), /EEXIST/);
        assert.equal(fs.readFileSync(f, 'utf8'), 'ORIGINAL');
        writeOutput({ a: 2 }, path.join(dir, 'new.json'), 'x', { noClobber: true });
        assert.match(fs.readFileSync(path.join(dir, 'new.json'), 'utf8'), /"a": 2/);
        writeOutput({ a: 3 }, f, 'x');
        assert.match(fs.readFileSync(f, 'utf8'), /"a": 3/);
      } finally { process.stderr.write = se; console.log = so; }
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('exclusive atomic write: the link is the commit point', () => {
  test('a temp-name unlink failure AFTER the link published the file is not a failed write', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excl-'));
    const se = process.stderr.write; const err = [];
    process.stderr.write = (s) => { err.push(String(s)); return true; };
    try {
      const f = path.join(dir, 'out.json');
      atomicWriteFileSyncImpl(f, 'DATA', { exclusive: true, unlinkFn: () => { throw new Error('EPERM temp'); } });
      assert.equal(fs.readFileSync(f, 'utf8'), 'DATA');
      assert.match(err.join(''), /was written; its temp name .* could not be removed/);
      assert.throws(() => atomicWriteFileSyncImpl(f, 'OTHER', { exclusive: true }), /EEXIST/);
      assert.equal(fs.readFileSync(f, 'utf8'), 'DATA');
    } finally { process.stderr.write = se; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  test('a failed write before the link leaves no destination file and no temp file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excl-'));
    try {
      const f = path.join(dir, 'out.json');
      assert.throws(() => atomicWriteFileSyncImpl(f, 'DATA', { exclusive: true, linkFn: () => { throw Object.assign(new Error('boom'), { code: 'EIO' }); } }), /boom/);
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  test('writeOutput noClobber never leaves a truncated file at the final path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excl-'));
    const se = process.stderr.write; const so = console.log;
    process.stderr.write = () => true; console.log = () => {};
    try {
      const circular = {}; circular.self = circular;   // JSON.stringify throws BEFORE anything is created
      assert.throws(() => writeOutput(circular, path.join(dir, 'x.json'), 's', { noClobber: true }));
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally { process.stderr.write = se; console.log = so; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('CLI integration (fixture provider): the suggested rerun never replaces the original result', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const run = (argv) => spawnSync(process.execPath, argv, { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', CLAUDE_BACKEND: 'sdk' } });
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-cli-'));
    fs.writeFileSync(path.join(dir, 'plan.md'), '# plan\n');
    fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ rounds: [], changed_files: ['a.mjs'] }));
    return dir;
  };
  test('refuseExistingOut: only with the flag AND an existing file', () => {
    assert.match(refuseExistingOut('o.json', true, () => true), /already exists/);
    assert.equal(refuseExistingOut('o.json', true, () => false), null);
    assert.equal(refuseExistingOut('o.json', false, () => true), null);
    assert.equal(refuseExistingOut(null, true, () => true), null);
  });
  test('the generated rerun writes a sibling; the original stays byte-identical; a second run is refused', () => {
    const dir = setup();
    try {
      const orig = path.join(dir, 'result.json');
      const plain = run(['scripts/gemini-review.mjs', 'review', path.join(dir, 'plan.md'), path.join(dir, 'transcript.json'), '--provider', 'fixture', '--out', orig]);
      assert.equal(plain.status, 0, plain.stderr);
      const before = fs.readFileSync(orig);
      const hint = buildRerunHint(['review', path.join(dir, 'plan.md'), path.join(dir, 'transcript.json'), '--provider', 'fixture', '--out', orig], partial);
      const first = run(hint.argv.slice(1));
      assert.equal(first.status, 0, first.stderr);
      assert.ok(fs.existsSync(hint.outFile), 'the rerun wrote its own file');
      assert.deepEqual(fs.readFileSync(orig), before, 'the original result is byte-identical');
      const again = run(hint.argv.slice(1));
      assert.equal(again.status, 1, 'the rerun destination already exists: refused');
      assert.match(again.stderr, /already exists/);
      const direct = run(['scripts/gemini-review.mjs', 'review', path.join(dir, 'plan.md'), path.join(dir, 'transcript.json'), '--provider', 'fixture', '--out', orig, '--no-clobber']);
      assert.equal(direct.status, 1);
      assert.deepEqual(fs.readFileSync(orig), before);
      const overwrite = run(['scripts/gemini-review.mjs', 'review', path.join(dir, 'plan.md'), path.join(dir, 'transcript.json'), '--provider', 'fixture', '--out', orig]);
      assert.equal(overwrite.status, 0, 'without the flag, overwrite-on-retry is unchanged');
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('a leftover temp name cannot corrupt a later exclusive write (hard-link hazard)', () => {
  test('after a forced post-link cleanup failure, a second write in the same ms does not truncate the first', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excl-'));
    const se = process.stderr.write; process.stderr.write = () => true;
    const realNow = Date.now; Date.now = () => 1234;   // freeze the clock: the old name was PID+ms, so a same-ms write collided
    try {
      const a = path.join(dir, 'a.json'); const b = path.join(dir, 'b.json');
      atomicWriteFileSyncImpl(a, 'FIRST', { exclusive: true, unlinkFn: () => { throw new Error('cleanup failed'); } });
      atomicWriteFileSyncImpl(b, 'SECOND', { exclusive: true });
      assert.equal(fs.readFileSync(a, 'utf8'), 'FIRST', 'the published file was not truncated through a stray hard link');
      assert.equal(fs.readFileSync(b, 'utf8'), 'SECOND');
    } finally { Date.now = realNow; process.stderr.write = se; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});
