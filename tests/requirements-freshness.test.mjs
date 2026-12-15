/**
 * Tests for the per-file content hash the requirements ledger records (plan: docs/plans/rules-in-audits.md §2.2, Phase 1).
 * No provider is called: `call` and `pairCall` are always injected.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contentHash } from '../scripts/lib/requirements/freshness.mjs';
import { extractRequirements } from '../scripts/lib/requirements/extract.mjs';
import { answerNothing } from '../scripts/lib/requirements/pairing.mjs';
import { spawnSync } from '../scripts/lib/child-process.mjs';
import { backfillHashes, writeBackfill } from '../scripts/lib/requirements/backfill-hashes.mjs';
import { reconcile, writeLedger } from '../scripts/lib/requirements/ledger.mjs';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
function tempRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-fresh-'));
  made.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** A model that answers every extraction call with one requirement for the first file of its prompt. */
function answering(extra = () => {}) {
  const prompts = [];
  const call = async ({ topic }) => {
    prompts.push(topic);
    extra(topic);
    const file = /### (\S+)/.exec(topic)?.[1] ?? 'a.mjs';
    return {
      state: 'success', usage: { inputTokens: 1, outputTokens: 1 }, estimatedCostUsd: 0,
      text: JSON.stringify({ requirements: [{ assertion: `The ${file} module keeps its invariant.`, kind: 'correctness', checkable: true, provenance: [{ file, anchor: 'fn' }] }] }),
    };
  };
  return { call, prompts, pairCall: async ({ prompt }) => ({ state: 'success', text: answerNothing(prompt), usage: { inputTokens: 1, outputTokens: 1 }, estimatedCostUsd: 0 }) };
}

describe('contentHash', () => {
  it('is a 64-hex sha256 of the bytes with LF line endings', () => {
    assert.equal(contentHash(Buffer.from('a\r\nb\r\n')), sha('a\nb\n'));
    assert.match(contentHash('x'), /^[0-9a-f]{64}$/);
  });

  it('CRLF and LF checkouts of the same file give the same hash; different content does not', () => {
    assert.equal(contentHash(Buffer.from('one\r\ntwo\r\n')), contentHash(Buffer.from('one\ntwo\n')));
    assert.notEqual(contentHash('one\ntwo\n'), contentHash('one\ntwo!\n'));
  });

  it('a lone CR survives (only CR+LF is folded)', () => {
    assert.notEqual(contentHash('a\rb'), contentHash('ab'));
  });
});

describe('extractRequirements records a hash of the bytes it read', () => {
  it('hashes the ORIGINAL bytes (LF endings) while the model gets the redacted text of that same read, even if the file changes during the call', async () => {
    const secret = `sk-${'a'.repeat(24)}`;
    const original = `// config\r\nconst k = "${secret}";\r\nexport const x = 1;\r\n`;
    const dir = tempRepo({ 'a.mjs': original });
    const m = answering(() => fs.writeFileSync(path.join(dir, 'a.mjs'), 'REWRITTEN WHILE THE MODEL RUNS\n'));
    const out = await extractRequirements({ files: ['a.mjs'], baseDir: dir, runs: 2, call: m.call, pairCall: m.pairCall });
    assert.equal(out.fileHashes['a.mjs'], sha(original.replace(/\r\n/g, '\n')), 'the hash is of what was read, not of what is on disk now');
    assert.ok(m.prompts.every((p) => !p.includes(secret)), 'the secret never reaches the model');
    assert.ok(m.prompts.every((p) => p.includes('[REDACTED') && p.includes('export const x = 1;')), 'the model gets the redacted text of the same read');
    assert.ok(m.prompts.every((p) => !p.includes('REWRITTEN')), 'the model never sees the later on-disk edit');
  });

  it('a CRLF and an LF copy of one file hash the same', async () => {
    const lf = tempRepo({ 'a.mjs': 'export const x = 1;\nexport const y = 2;\n' });
    const crlf = tempRepo({ 'a.mjs': 'export const x = 1;\r\nexport const y = 2;\r\n' });
    const m = answering();
    const a = await extractRequirements({ files: ['a.mjs'], baseDir: lf, runs: 1, call: m.call, pairCall: m.pairCall });
    const b = await extractRequirements({ files: ['a.mjs'], baseDir: crlf, runs: 1, call: m.call, pairCall: m.pairCall });
    assert.equal(a.fileHashes['a.mjs'], b.fileHashes['a.mjs']);
  });

  it('a file whose extraction failed has no hash and is not covered; the other file keeps both', async () => {
    const big = (tag) => `// ${tag}\n${'const filler = 1;\n'.repeat(3000)}`; // 13.5k tokens each: under the 18k batch budget, so not split, but two never share a batch
    const dir = tempRepo({ 'a.mjs': big('a'), 'b.mjs': big('b') });
    const m = answering();
    const call = async (args) => {
      if (args.topic.includes('### b.mjs')) return { state: 'error', errorMessage: 'boom', usage: { inputTokens: 0, outputTokens: 0 } };
      return m.call(args);
    };
    const out = await extractRequirements({ files: ['a.mjs', 'b.mjs'], baseDir: dir, runs: 2, call, pairCall: m.pairCall });
    assert.deepEqual(out.coveredFiles, ['a.mjs']);
    assert.deepEqual(Object.keys(out.fileHashes), ['a.mjs'], 'a half-read file never looks current');
  });

  it('a covered file that is now a link to a sensitive path is refused before any model call', async () => {
    const dir = tempRepo({ '.env': 'SECRET=1\n' });
    try { fs.symlinkSync(path.join(dir, '.env'), path.join(dir, 'innocent.mjs')); } catch { return; } // no symlink right on this machine
    const m = answering();
    await assert.rejects(extractRequirements({ files: ['innocent.mjs'], baseDir: dir, call: m.call, pairCall: m.pairCall }), /sensitive/);
    assert.equal(m.prompts.length, 0);
  });
});

// ── the one-off hash backfill (scripts/lib/requirements/backfill-hashes.mjs) ─────────────────────

describe('backfill-hashes — a hash only for a file whose content is unchanged since its rules were read', () => {
  const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf-8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const rule = (id, file) => ({
    id, assertion: `The ${file} module keeps invariant ${id}.`, kind: 'correctness', checkable: true,
    provenance: [{ file, anchor: 'fn' }], appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high',
  });

  function fixture() {
    const dir = tempRepo({ 'a.mjs': 'export const a = 1;\n', 'b.mjs': 'export const b = 1;\n', 'c.mjs': 'export const c = 1;\n' });
    git(dir, 'init', '-q'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'sources');
    const extracted = git(dir, 'rev-parse', 'HEAD');
    // the ledger lands in its own commit, from rules read at `extracted`
    const ledger = reconcile({
      candidates: [rule('REQ-correctness-aaaaaaaa', 'a.mjs'), rule('REQ-correctness-bbbbbbbb', 'b.mjs')],
      coveredFiles: ['a.mjs', 'b.mjs', 'c.mjs'], extractionSourceSha: extracted,
    });
    writeLedger(ledger, { baseDir: dir });
    git(dir, 'add', '.requirements/ledger.json'); git(dir, 'commit', '-q', '-m', 'ledger');
    return { dir, extracted };
  }

  it('hashes the unchanged files and not the one that changed after its rules were read', () => {
    const { dir } = fixture();
    fs.writeFileSync(path.join(dir, 'b.mjs'), 'export const b = 2;\n');
    git(dir, 'add', 'b.mjs'); git(dir, 'commit', '-q', '-m', 'edit b');
    const { hashes, counts } = backfillHashes({ repo: dir });
    assert.deepEqual(Object.keys(hashes).sort(), ['a.mjs', 'c.mjs']);
    assert.equal(hashes['a.mjs'], sha('export const a = 1;\n'));
    assert.equal(counts.changed, 1);
  });

  it('NEGATIVE CONTROL — the ledger-wide sha alone would have called the changed file unchanged: it is the extraction commit PER FILE that decides', () => {
    // A second extraction run at a later commit covers only a.mjs and overwrites the one sha; b.mjs was read at the FIRST commit.
    const { dir } = fixture();
    fs.writeFileSync(path.join(dir, 'b.mjs'), 'export const b = 2;\n');
    git(dir, 'add', 'b.mjs'); git(dir, 'commit', '-q', '-m', 'edit b');
    const later = git(dir, 'rev-parse', 'HEAD');
    const prior = JSON.parse(fs.readFileSync(path.join(dir, '.requirements/ledger.json'), 'utf-8'));
    writeLedger(reconcile({ candidates: [rule('REQ-correctness-aaaaaaaa', 'a.mjs')], coveredFiles: ['a.mjs'], priorLedger: prior, extractionSourceSha: later }), { baseDir: dir });
    git(dir, 'add', '.requirements/ledger.json'); git(dir, 'commit', '-q', '-m', 'ledger 2');
    const { hashes, counts } = backfillHashes({ repo: dir });
    assert.ok(!('b.mjs' in hashes), 'b.mjs was read before it changed: no hash');
    assert.ok('a.mjs' in hashes);
    assert.equal(counts.naiveWrongUnchanged, 1, 'the single recorded sha would have called it unchanged');
  });

  it('a file with a non-ASCII name is found (git quotes such paths unless asked for NUL-separated output)', () => {
    const dir = tempRepo({ 'caf\u00e9.mjs': 'export const c = 1;\n' });
    git(dir, 'init', '-q'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'sources');
    const extracted = git(dir, 'rev-parse', 'HEAD');
    writeLedger(reconcile({ candidates: [rule('REQ-correctness-aaaaaaaa', 'caf\u00e9.mjs')], coveredFiles: ['caf\u00e9.mjs'], extractionSourceSha: extracted }), { baseDir: dir });
    git(dir, 'add', '.requirements/ledger.json'); git(dir, 'commit', '-q', '-m', 'ledger');
    const { hashes, counts } = backfillHashes({ repo: dir });
    assert.ok('caf\u00e9.mjs' in hashes, JSON.stringify(counts));
  });

  it('writeBackfill refuses a ledger that differs from HEAD, and never overwrites a recorded hash', () => {
    const { dir } = fixture();
    const p = path.join(dir, '.requirements/ledger.json');
    const l = JSON.parse(fs.readFileSync(p, 'utf-8'));
    fs.writeFileSync(p, `${JSON.stringify({ ...l, fileHashes: { 'a.mjs': 'f'.repeat(64) } }, null, 2)}\n`);
    assert.throws(() => writeBackfill({ repo: dir }), /differs from HEAD/);
    git(dir, 'add', '.requirements/ledger.json'); git(dir, 'commit', '-q', '-m', 'ledger with a hash');
    writeBackfill({ repo: dir });
    const after = JSON.parse(fs.readFileSync(p, 'utf-8'));
    assert.equal(after.fileHashes['a.mjs'], 'f'.repeat(64), 'the recorded hash stays');
    assert.ok(after.fileHashes['b.mjs'], 'a missing one is filled');
  });

  it('a file that no longer exists gets no hash', () => {
    const { dir } = fixture();
    git(dir, 'rm', '-q', 'c.mjs'); git(dir, 'commit', '-q', '-m', 'remove c');
    const { hashes, counts } = backfillHashes({ repo: dir });
    assert.ok(!('c.mjs' in hashes));
    assert.equal(counts.gone, 1);
  });
});
