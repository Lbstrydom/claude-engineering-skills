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

// ── the reader (plan §2.2, Phase 4): which rules an audit may still show ──────────────────────────

import { getRequirementsContext, rubricNotices } from '../scripts/lib/requirements/context.mjs';
import { resolveForkPoint, hashesAtCommit, partitionByFreshness, hiddenLine } from '../scripts/lib/requirements/freshness.mjs';
import { buildPromptContext } from '../scripts/lib/audit/round-context.mjs';
import { buildAuditRunContext } from '../scripts/lib/audit/audit-run-context.mjs';

describe('a rule is shown only when its files still hold what was read', () => {
  const G = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf-8' }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const ruleOf = (id, file, text, extra = {}) => ({
    id, assertion: text, kind: 'correctness', checkable: true, provenance: [{ file, anchor: 'f' }, ...(extra.more || []).map((f) => ({ file: f, anchor: 'f' }))],
    appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high',
  });

  /** main with src/a.mjs, src/b.mjs, src/lib.mjs, a ledger with one rule each hashed from what main holds, pushed to a bare origin. */
  function repo({ hashes = true, remote = true, status = {} } = {}) {
    const dir = tempRepo({ 'src/a.mjs': "import './lib.mjs';\nexport const a = 1;\n", 'src/b.mjs': 'export const b = 1;\n', 'src/lib.mjs': 'export const l = 1;\n' });
    G(dir, 'init', '-q', '-b', 'main');
    const cands = [ruleOf('REQ-correctness-aaaaaaaa', 'src/a.mjs', 'RULE-A holds.'), ruleOf('REQ-correctness-bbbbbbbb', 'src/b.mjs', 'RULE-B holds.'), ruleOf('REQ-correctness-cccccccc', 'src/lib.mjs', 'RULE-L holds.')];
    const files = ['src/a.mjs', 'src/b.mjs', 'src/lib.mjs'];
    const fileHashes = Object.fromEntries(files.map((f) => [f, contentHash(fs.readFileSync(path.join(dir, f)))]));
    const ledger = reconcile({ candidates: cands, coveredFiles: files, gapAssessments: cands.map((c) => ({ requirementId: c.id, gap: 'none', conflictsWith: [], rationale: 't' })), fileHashes: hashes ? fileHashes : {} });
    for (const r of ledger.requirements) if (status[r.id]) r.status = status[r.id];
    writeLedger(ledger, { baseDir: dir });
    G(dir, 'add', '.'); G(dir, 'commit', '-q', '-m', 'main');
    if (remote) {
      const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'req-fresh-origin-')); made.push(bare);
      G(bare, 'init', '-q', '--bare', '-b', 'main');
      G(dir, 'remote', 'add', 'origin', bare); G(dir, 'push', '-q', '-u', 'origin', 'main');
    }
    return dir;
  }
  const edit = (dir, f, body, msg) => { fs.writeFileSync(path.join(dir, f), body); G(dir, 'add', f); G(dir, 'commit', '-q', '-m', msg); return G(dir, 'rev-parse', 'HEAD'); };
  const shownIds = (r) => [...r.block.matchAll(/RULE-(\w)/g)].map((m) => m[1]).sort().join('');
  const ctx = (dir, o = {}) => getRequirementsContext({ targetPaths: ['src/a.mjs', 'src/b.mjs'], baseDir: dir, fork: { auditBase: G(dir, 'rev-parse', 'HEAD~1') }, ...o });

  it('a file the diff changed keeps its rules: they are compared with the version at the fork point', () => {
    const dir = repo();
    edit(dir, 'src/a.mjs', "import './lib.mjs';\nexport const a = 2; // the change under audit\n", 'change a');
    const r = ctx(dir);
    assert.equal(shownIds(r), 'ABL');
    assert.equal(r.staleCount, 0);
    const control = getRequirementsContext({ targetPaths: ['src/a.mjs', 'src/b.mjs'], baseDir: dir });
    assert.equal(control.staleCount, 1, 'CONTROL — comparing with the working tree hides the rules of exactly the file the diff changed');
    assert.equal(shownIds(control), 'BL');
  });

  it('a second commit on a pushed branch still sees the rules of the file its first commit changed', () => {
    const dir = repo();
    G(dir, 'checkout', '-q', '-b', 'feat');
    const first = edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'first');
    G(dir, 'push', '-q', '-u', 'origin', 'feat');
    const second = edit(dir, 'src/b.mjs', 'export const b = 2;\n', 'second');
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs', 'src/b.mjs'], baseDir: dir, fork: { auditBase: first } });
    assert.equal(shownIds(r), 'AB', 'both: A (changed by commit 1, planned) and B (changed by commit 2)');
    assert.match(r.forkNote, new RegExp(`${G(dir, 'rev-parse', 'origin/main').slice(0, 12)}.*${first.slice(0, 12)}`), 'names the fork point and the audit base');
    assert.ok(second);
    // CONTROL — the upstream branch as the base (@{u} is the branch's own pushed copy) judges rules against the branch itself.
    const upstream = G(dir, 'rev-parse', '@{u}');
    const wrong = hashesAtCommit({ baseDir: dir, commit: upstream, paths: ['src/a.mjs'] });
    const partition = partitionByFreshness({ rules: [ruleOf('REQ-correctness-aaaaaaaa', 'src/a.mjs', 'x')], fileHashes: JSON.parse(fs.readFileSync(path.join(dir, '.requirements/ledger.json'), 'utf-8')).fileHashes, current: wrong.hashes });
    assert.equal(partition.staleCount, 1, 'CONTROL — @{u} hides the rule of the file the first commit changed');
  });

  it('stderr names both commits when the fork point and the audit base differ', () => {
    const dir = repo();
    G(dir, 'checkout', '-q', '-b', 'feat');
    const first = edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'first');
    edit(dir, 'src/b.mjs', 'export const b = 2;\n', 'second');
    const lines = rubricNotices(getRequirementsContext({ targetPaths: ['src/b.mjs'], baseDir: dir, fork: { auditBase: first } })).join('');
    assert.match(lines, new RegExp(`fork point ${G(dir, 'rev-parse', 'origin/main').slice(0, 12)}`));
    assert.match(lines, new RegExp(`audit's base ${first.slice(0, 12)}`));
  });

  it('a file changed on main since its rules were read is hidden, counted, and said so in the block', () => {
    const dir = repo();
    edit(dir, 'src/b.mjs', 'export const b = 99; // changed on main after extraction\n', 'main moved');
    G(dir, 'push', '-q', 'origin', 'main');
    G(dir, 'checkout', '-q', '-b', 'feat');
    edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'feature');
    const r = ctx(dir);
    assert.equal(r.staleCount, 1);
    assert.equal(shownIds(r), 'A');
    assert.match(r.block, /1 in-scope rule\(s\) hidden: 1 from files changed since their rules were read/);
    assert.equal(r.stale, true);
  });

  it('a ledger with no hashes hides every rule, says why, and still sends the block', () => {
    const dir = repo({ hashes: false });
    edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'change a');
    const r = ctx(dir);
    assert.equal(r.noHashCount, 2);
    assert.equal(shownIds(r), '');
    assert.match(r.block, /2 in-scope rule\(s\) hidden: 2 with no recorded content/);
    assert.match(r.block, /\(none shown\)/, 'no rules shown must not read as no rules apply');
    assert.notEqual(r.block, '');
    assert.match(rubricNotices(r).join(''), /hidden: 2 with no recorded content.*requirements/s);
  });

  it('a base that cannot be resolved shows nothing and counts every in-scope rule as unverified, with the reason', () => {
    const dir = repo();
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs', 'src/b.mjs'], baseDir: dir, fork: { auditBase: 'f'.repeat(40) } });
    assert.equal(r.unverifiedCount, 3, 'a, b, and the module a imports');
    assert.equal(shownIds(r), '');
    assert.match(r.block, /3 in-scope rule\(s\) hidden: 3 that could not be checked \(the audit's base could not be resolved/);
    assert.notEqual(r.block, '');
  });

  it('a ledger in a directory that is not a git repository is unverified too', () => {
    const dir = tempRepo({ 'src/a.mjs': 'export const a = 1;\n' });
    const c = ruleOf('REQ-correctness-aaaaaaaa', 'src/a.mjs', 'RULE-A holds.');
    writeLedger(reconcile({ candidates: [c], coveredFiles: ['src/a.mjs'], gapAssessments: [{ requirementId: c.id, gap: 'none', conflictsWith: [], rationale: 't' }], fileHashes: { 'src/a.mjs': contentHash('export const a = 1;\n') } }), { baseDir: dir });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, fork: { auditBase: null } });
    assert.equal(r.unverifiedCount, 1);
    assert.equal(shownIds(r), '');
  });

  it('a git repo with a ledger but no commits at all is unverified too, not a crash', () => {
    const dir = tempRepo({ 'src/a.mjs': 'export const a = 1;\n' });
    G(dir, 'init', '-q', '-b', 'main');
    const h = { 'src/a.mjs': contentHash(fs.readFileSync(path.join(dir, 'src/a.mjs'))) };
    const c = ruleOf('REQ-correctness-aaaaaaaa', 'src/a.mjs', 'RULE-A holds.');
    writeLedger(reconcile({ candidates: [c], coveredFiles: ['src/a.mjs'], gapAssessments: [{ requirementId: c.id, gap: 'none', conflictsWith: [], rationale: 't' }], fileHashes: h }), { baseDir: dir });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, fork: { auditBase: null } });
    assert.equal(r.unverifiedCount, 1);
  });

  it('no origin branch: the rules are shown, compared with the audit base, and stderr says so', () => {
    const dir = repo({ remote: false });
    edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'change a');
    const r = ctx(dir);
    assert.equal(shownIds(r), 'AB');
    assert.match(r.forkNote, /no fork point with origin\/main/);
  });

  it('a file the diff deletes keeps its rules (compared at the fork point)', () => {
    const dir = repo();
    G(dir, 'rm', '-q', 'src/b.mjs'); G(dir, 'commit', '-q', '-m', 'delete b');
    const r = ctx(dir);
    assert.equal(shownIds(r), 'ABL');
  });

  it('an edit made on disk while the audit runs cannot change the verdict: the bytes come from git, not the disk', () => {
    const dir = repo();
    edit(dir, 'src/a.mjs', "import './lib.mjs';\nexport const a = 2;\n", 'change a');
    fs.writeFileSync(path.join(dir, 'src/lib.mjs'), 'export const l = 12345; // edited during the audit\n');
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, fork: { auditBase: G(dir, 'rev-parse', 'HEAD~1') } });
    assert.equal(shownIds(r), 'AL', 'the imported file is judged by its committed version');
    const control = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir });
    assert.equal(shownIds(control), '', 'CONTROL — the working tree would hide both the changed file\'s rule and the edited imported file\'s rule');
  });

  it('a plan audit or brainstorm (no fork) compares with the disk; CRLF on disk is the same content', () => {
    const dir = repo({ remote: false });
    fs.writeFileSync(path.join(dir, 'src/b.mjs'), 'export const b = 1;\r\n');
    const same = getRequirementsContext({ targetPaths: ['src/b.mjs'], baseDir: dir });
    assert.equal(shownIds(same), 'B');
    fs.writeFileSync(path.join(dir, 'src/b.mjs'), 'export const b = 2;\r\n');
    const changed = getRequirementsContext({ targetPaths: ['src/b.mjs'], baseDir: dir });
    assert.equal(changed.staleCount, 1);
    assert.equal(shownIds(changed), '');
  });

  it('a rule read from two files is hidden when either has changed', () => {
    const rule2 = ruleOf('REQ-correctness-dddddddd', 'src/a.mjs', 'two files', { more: ['src/b.mjs'] });
    const hashes = { 'src/a.mjs': 'a'.repeat(64), 'src/b.mjs': 'b'.repeat(64) };
    assert.equal(partitionByFreshness({ rules: [rule2], fileHashes: hashes, current: new Map([['src/a.mjs', 'a'.repeat(64)], ['src/b.mjs', 'b'.repeat(64)]]) }).fresh.length, 1);
    assert.equal(partitionByFreshness({ rules: [rule2], fileHashes: hashes, current: new Map([['src/a.mjs', 'a'.repeat(64)], ['src/b.mjs', 'x'.repeat(64)]]) }).staleCount, 1);
    assert.equal(partitionByFreshness({ rules: [rule2], fileHashes: { 'src/a.mjs': 'a'.repeat(64) }, current: new Map([['src/a.mjs', 'a'.repeat(64)]]) }).noHashCount, 1);
  });

  it('hiddenLine says nothing when nothing was hidden and counts every kind otherwise', () => {
    assert.equal(hiddenLine({}), null);
    assert.equal(hiddenLine({ staleCount: 9, noHashCount: 3 }), '12 in-scope rule(s) hidden: 9 from files changed since their rules were read, 3 with no recorded content');
  });

  it('resolveForkPoint infers the base the way round 1 does when the audit holds only the text HEAD~1', () => {
    const dir = repo();
    const head = edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'change a');
    const clean = resolveForkPoint({ baseDir: dir, auditBase: 'HEAD~1', workingTreeDirty: false });
    assert.equal(clean.ok, true);
    assert.equal(clean.baseSha, G(dir, 'rev-parse', 'HEAD~1'));
    const dirty = resolveForkPoint({ baseDir: dir, auditBase: 'HEAD~1', workingTreeDirty: true });
    assert.equal(dirty.baseSha, head);
    assert.equal(dirty.forkSha, G(dir, 'rev-parse', 'origin/main'));
  });

  it('resolveForkPoint compares with the remote\'s own default branch, and with origin/main when none is recorded', () => {
    const dir = repo();
    const main = G(dir, 'rev-parse', 'origin/main');
    const trunk = edit(dir, 'src/a.mjs', 'export const a = 2;\n', 'on trunk');
    const head = edit(dir, 'src/b.mjs', 'export const b = 2;\n', 'on the branch');
    G(dir, 'update-ref', 'refs/remotes/origin/trunk', trunk);
    assert.equal(resolveForkPoint({ baseDir: dir, auditBase: head }).forkSha, main, 'CONTROL: no origin/HEAD');
    G(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    assert.equal(resolveForkPoint({ baseDir: dir, auditBase: head }).forkSha, trunk);
  });

  it('hashesAtCommit reads many files at once, maps an absent path to null and never lets a newline split a request', () => {
    const dir = repo();
    const got = hashesAtCommit({ baseDir: dir, commit: 'HEAD', paths: ['src/a.mjs', 'src/nope.mjs', 'src/a.mjs\nsrc/b.mjs'] });
    assert.equal(got.ok, true);
    assert.equal(got.hashes.get('src/a.mjs'), contentHash(fs.readFileSync(path.join(dir, 'src/a.mjs'))));
    assert.equal(got.hashes.get('src/nope.mjs'), null);
    assert.equal(got.hashes.get('src/a.mjs\nsrc/b.mjs'), null);
    assert.equal(hashesAtCommit({ baseDir: dir, commit: 'f'.repeat(40), paths: ['src/a.mjs'] }).hashes.get('src/a.mjs'), null);
  });
});

describe('the audit run passes the reader to the context builder', () => {
  const G = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf-8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  function repoWithInferred() {
    const dir = tempRepo({ 'src/a.mjs': 'export const a = 1;\n' });
    G(dir, 'init', '-q', '-b', 'main');
    const c = (id, text) => ({ id, assertion: text, kind: 'correctness', checkable: true, provenance: [{ file: 'src/a.mjs', anchor: 'f' }], appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high' });
    const cs = [c('REQ-correctness-aaaaaaaa', 'ACTIVE-ONE holds.'), c('REQ-correctness-bbbbbbbb', 'INFERRED-ONE holds.')];
    const l = reconcile({ candidates: cs, coveredFiles: ['src/a.mjs'], gapAssessments: cs.map((x) => ({ requirementId: x.id, gap: 'none', conflictsWith: [], rationale: 't' })), fileHashes: { 'src/a.mjs': contentHash('export const a = 1;\n') } });
    l.requirements.find((r) => r.id === 'REQ-correctness-bbbbbbbb').status = 'inferred-only';
    writeLedger(l, { baseDir: dir });
    G(dir, 'add', '.'); G(dir, 'commit', '-q', '-m', 'one');
    fs.writeFileSync(path.join(dir, 'src/a.mjs'), 'export const a = 2;\n'); G(dir, 'add', '.'); G(dir, 'commit', '-q', '-m', 'two');
    return dir;
  }
  const run = (dir, planless) => buildPromptContext({
    historyContext: '', planFound: ['src/a.mjs'], found: ['src/a.mjs'], missing: [], addedFromScope: [], scopeMode: 'diff', changedFiles: ['src/a.mjs'],
    planless, auditBaseCommit: G(dir, 'rev-parse', 'HEAD~1'), workingTreeDirty: false, baseDir: dir,
  });

  it('a code audit with a plan gets the tested wording and the inferred-only rule of the changed file', () => {
    const { requirementsRubric, requirementsMeta } = run(repoWithInferred(), false);
    assert.match(requirementsRubric, /The plan outranks them/);
    assert.match(requirementsRubric, /ACTIVE-ONE/);
    assert.match(requirementsRubric, /INFERRED-ONE/);
    assert.deepEqual(requirementsMeta, { inScope: 2, shown: 2, omitted: 0, staleCount: 0, noHashCount: 0, unverifiedCount: 0 });
  });

  it('a plan-less code audit keeps today\'s wording and active rules only, even over the same ledger', () => {
    const { requirementsRubric } = run(repoWithInferred(), true);
    assert.match(requirementsRubric, /Verify the diff violates NONE of these repo invariants\./);
    assert.match(requirementsRubric, /ACTIVE-ONE/);
    assert.doesNotMatch(requirementsRubric, /INFERRED-ONE|The plan outranks them/);
  });

  it('buildAuditRunContext carries planless onto the context, false by default', async () => {
    assert.equal((await buildAuditRunContext({ openai: {}, planContent: 'p', planless: true })).planless, true);
    assert.equal((await buildAuditRunContext({ openai: {}, planContent: 'p' })).planless, false);
  });
});
