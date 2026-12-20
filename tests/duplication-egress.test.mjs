/**
 * @fileoverview Tier 3, same-commit egress test for the duplication wave (AGENTS.md testing doctrine: sensitive-path egress
 * is test-first and non-negotiable). It asserts the composed artifact a real audit would send to an external LLM, against the
 * REAL path classifier, not a fake.
 *
 *  1. A secret-shaped excerpt never reaches the assembled prompt (refuse, never scrub-and-send).
 *  2. A sensitive path, lexical or reached through a symlink, never enters the corpus, so it can be neither matched nor sent.
 *  (Both gates also have focused tests in duplication-review.test.mjs and lookalike-corpus.test.mjs.)
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from '../scripts/lib/child-process.mjs';
import { runDuplicationAnalysis } from '../scripts/lib/audit/duplication-detector.mjs';
import { reviewPairs } from '../scripts/lib/audit/duplication-review.mjs';
import * as S from './fixtures/lookalike-sources.mjs';

const skipOnWin = process.platform === 'win32';
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-egress-'));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), text);
  }
  const g = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't'); g('add', '-A'); g('commit', '-q', '-m', 'base');
  return root;
}
const sent = [];
const callReviewer = async (prompt) => {
  sent.push(prompt);
  const ids = [...prompt.matchAll(/### Pair (\S+)/g)].map((m) => m[1]);
  return { decisions: ids.map((id) => ({ candidateId: id, decision: 'keep', severity: 'MEDIUM', rationale: 'r' })) };
};

describe('end to end: parsed pairs through the review', () => {
  it('a secret-shaped literal inside a copied function is refused, not scrubbed and sent', async () => {
    const withKey = (name) => S.PARSE_ROWS.replace('parseRows', name).replace('const rows = [];', 'const rows = []; const key = "AKIAABCDEFGHIJKLMNOP";');
    const root = repo({ 'a.mjs': withKey('parseRows') });
    fs.writeFileSync(path.join(root, 'p.mjs'), withKey('probeRows').replace('rows.push(cells)', 'rows.push(cells, 1)'));
    const r = await runDuplicationAnalysis({ repoRoot: root, changedFiles: [{ status: 'added', currentPath: 'p.mjs' }], auditBaseCommit: 'HEAD' });
    assert.equal(r.pairs.length, 1, 'vacuous-pass guard: the pair really was found');
    sent.length = 0;
    const out = await reviewPairs(r.pairs, { repoRoot: root, callReviewer });
    assert.equal(out.refused.length, 1);
    assert.equal(sent.length, 0);
  });

  it('control: the same pair without the secret is sent, and the excerpt is the parsed text', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS });
    fs.writeFileSync(path.join(root, 'p.mjs'), S.PARSE_ROWS.replace('parseRows', 'probeRows').replace('rows.push(cells)', 'rows.push(cells, 1)'));
    const r = await runDuplicationAnalysis({ repoRoot: root, changedFiles: [{ status: 'added', currentPath: 'p.mjs' }], auditBaseCommit: 'HEAD' });
    sent.length = 0;
    const out = await reviewPairs(r.pairs, { repoRoot: root, callReviewer });
    assert.deepEqual(out.refused, []);
    assert.match(sent[0], /probeRows/);
  });

  it('the excerpt was captured at parse time: editing the file afterwards does not change what is sent', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS });
    fs.writeFileSync(path.join(root, 'p.mjs'), S.PARSE_ROWS.replace('parseRows', 'probeRows').replace('rows.push(cells)', 'rows.push(cells, 1)'));
    const r = await runDuplicationAnalysis({ repoRoot: root, changedFiles: [{ status: 'added', currentPath: 'p.mjs' }], auditBaseCommit: 'HEAD' });
    fs.writeFileSync(path.join(root, 'a.mjs'), 'const AWS_KEY = "AKIAABCDEFGHIJKLMNOP";\n');
    sent.length = 0;
    await reviewPairs(r.pairs, { repoRoot: root, callReviewer });
    assert.ok(!sent.join('').includes('AKIA'));
    assert.match(sent[0], /function parseRows/);
  });
});

describe('sensitive paths never enter the corpus', () => {
  it('a lexically sensitive file is not matched against', async () => {
    const root = repo({ '.env.production.mjs': S.PARSE_ROWS, 'secrets/db.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES });
    fs.writeFileSync(path.join(root, 'p.mjs'), S.PARSE_ROWS_RENAMED.replace('parseRows', 'probeRows'));
    const r = await runDuplicationAnalysis({ repoRoot: root, changedFiles: [{ status: 'added', currentPath: 'p.mjs' }], auditBaseCommit: 'HEAD' });
    assert.equal(r.state, 'clean');
  });

  it('an innocent-looking symlink into a sensitive target is not matched against', { skip: skipOnWin }, async () => {
    const root = repo({ 'secrets/db.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES });
    fs.symlinkSync(path.join(root, 'secrets', 'db.mjs'), path.join(root, 'notes.mjs'));
    fs.writeFileSync(path.join(root, 'p.mjs'), S.PARSE_ROWS_RENAMED.replace('parseRows', 'probeRows'));
    const r = await runDuplicationAnalysis({ repoRoot: root, changedFiles: [{ status: 'added', currentPath: 'p.mjs' }], auditBaseCommit: 'HEAD' });
    assert.equal(r.state, 'clean');
  });
});
