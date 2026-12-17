/**
 * The declared slim import (docs/plans/slim-instructions-trial.md §3.1, proof P1 and P2): the root
 * CLAUDE.md may import one hash-pinned file instead of AGENTS.md, and nothing else gets weaker.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runDriftCheck } from '../scripts/check-context-drift.mjs';

const SLIM = 'docs/reference/claude-slim-instructions.md';
const TESTED_HASH = '81478f4604df7df128187a391b83b9d07182d24507845ed8ada8d8b31c25cbc7';
const TEXT = '# Slim\n\n## Never\n\n- Stage by name only.\n';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const DECLARED = JSON.stringify({ slimImport: { path: SLIM, sha256: sha(TEXT) } });
const CLAUDE_SLIM = `# CLAUDE.md\n\n@./${SLIM}\n\nThe full rules are in \`AGENTS.md\`.\n`;
const CLAUDE_FULL = '# CLAUDE.md\n\n@./AGENTS.md\n';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-import-'));
  made.push(dir);
  const all = { 'AGENTS.md': '# AGENTS.md\n', 'CLAUDE.md': CLAUDE_SLIM, '.claude-context-allowlist.json': DECLARED, [SLIM]: TEXT, ...files };
  for (const [rel, content] of Object.entries(all)) {
    if (content === null) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}
const rules = (files) => runDriftCheck(repo(files), { strict: true }).findings.map((f) => f.ruleId);

describe('the declared slim import is accepted (P1)', () => {
  it('passes with the declared path', () => assert.deepEqual(rules({}), []));
  it('still accepts the AGENTS.md import while a slim import is declared', () => {
    assert.deepEqual(rules({ 'CLAUDE.md': CLAUDE_FULL }), []);
  });
  it('accepts a CRLF checkout of the slim file', () => {
    assert.deepEqual(rules({ [SLIM]: TEXT.replaceAll('\n', '\r\n') }), []);
  });
});

describe('the check did not get weaker (P2)', () => {
  const invalid = ['ctx/slim-import-invalid'];
  const missing = ['ctx/missing-import'];
  it('no import', () => assert.deepEqual(rules({ 'CLAUDE.md': '# CLAUDE.md\n\nSee AGENTS.md.\n' }), missing));
  it('an undeclared import', () => {
    assert.deepEqual(rules({ '.claude-context-allowlist.json': null }), missing);
    assert.deepEqual(rules({ 'CLAUDE.md': '@./docs/other.md\n\nAGENTS.md\n', 'docs/other.md': TEXT }), missing);
  });
  it('both imports, wherever the second one sits', () => {
    assert.deepEqual(rules({ 'CLAUDE.md': `${CLAUDE_SLIM}@./AGENTS.md\n` }), invalid);
    assert.deepEqual(rules({ 'CLAUDE.md': `${CLAUDE_FULL}${'\n'.repeat(40)}Also read @./${SLIM}\n` }), invalid);
  });
  it('a slim import below line 30 does not count, however much comment or fence sits above it', () => {
    for (const above of [`<!--\n${'x\n'.repeat(40)}-->\n`, `\`\`\`\n${'x\n'.repeat(40)}\`\`\`\n`]) {
      assert.deepEqual(rules({ 'CLAUDE.md': `${above}@./${SLIM}\nAGENTS.md\n` }), missing);
    }
  });
  it('a slim import inside a code span or an unclosed comment does not count', () => {
    for (const body of [`\`\`@./${SLIM}\`\``, `\`see\n@./${SLIM}\``, `<!--\n@./${SLIM}`]) {
      assert.deepEqual(rules({ 'CLAUDE.md': `AGENTS.md\n\n${body}\n` }), missing, body);
    }
  });
  it('the slim file is missing', () => assert.deepEqual(rules({ [SLIM]: null }), invalid));
  it('one character changed', () => assert.deepEqual(rules({ [SLIM]: TEXT.replace('only', 'onlY') }), invalid));
  it('a declared path that leaves the repo', () => {
    const outside = repo({});
    const rel = `../${path.basename(outside)}/${SLIM}`;
    assert.deepEqual(rules({
      'CLAUDE.md': `@${rel}\n\nAGENTS.md\n`,
      '.claude-context-allowlist.json': JSON.stringify({ slimImport: { path: rel, sha256: sha(TEXT) } }),
    }), invalid);
  });
  it('a folder link that resolves outside the repo', () => {
    const outside = repo({});
    const dir = repo({ [SLIM]: null });
    fs.rmSync(path.join(dir, 'docs'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.symlinkSync(path.join(outside, 'docs'), path.join(dir, 'docs'), 'junction');
    assert.deepEqual(runDriftCheck(dir).findings.map((f) => f.ruleId), invalid);
  });
  it('the slim import in a nested CLAUDE.md', () => {
    assert.deepEqual(rules({
      'CLAUDE.md': CLAUDE_FULL,
      'sub/AGENTS.md': '# AGENTS.md\n',
      'sub/CLAUDE.md': CLAUDE_SLIM,
      [`sub/${SLIM}`]: TEXT,
    }), missing);
  });
  it('CLAUDE.md does not name AGENTS.md, a comment not counting', () => {
    assert.deepEqual(rules({ 'CLAUDE.md': `@./${SLIM}\n<!-- AGENTS.md -->\n` }), invalid);
  });
  it('a slim import that is only commented out', () => {
    assert.deepEqual(rules({ 'CLAUDE.md': `<!--\n@./${SLIM}\n-->\nAGENTS.md\n` }), missing);
  });
});

describe('this repo\'s declaration', () => {
  it('pins the tested text, and the committed file is that text', () => {
    const declared = JSON.parse(fs.readFileSync('.claude-context-allowlist.json', 'utf8')).slimImport;
    assert.deepEqual(declared, { path: SLIM, sha256: TESTED_HASH });
    assert.equal(sha(fs.readFileSync(SLIM, 'utf8').replaceAll('\r\n', '\n')), TESTED_HASH);
  });
});
