/**
 * @fileoverview The R2+ rulings block and the prompt around it (`ledger.mjs`): what each ruling group claims, its order,
 * its caps and the text that reaches the auditor. A wrong line here either licenses a re-raise or suppresses a true one.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRulingsBlock, buildR2SystemPrompt, R2_ROUND_MODIFIER } from '../scripts/lib/ledger.mjs';

const e = (topicId, over = {}) => ({
  topicId, pass: 'backend', category: 'Cat', affectedFiles: ['a.js', 'b.js'], resolvedRound: 2,
  adjudicationOutcome: 'dismissed', remediationState: 'pending', ruling: 'overrule', rulingRationale: 'the guard exists', ...over,
});

function block(entries, pass = 'backend', opts, raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-rulings-'));
  const file = path.join(dir, 'ledger.json');
  fs.writeFileSync(file, raw ?? JSON.stringify({ version: 1, entries }));
  try { return buildRulingsBlock(file, pass, [], opts); }
  finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

const HEAD = '## YOUR PRIOR RULINGS (scoped to this pass)\n\nThese items were deliberated in prior rounds.\n';
const DISMISSED_HEAD = '### DISMISSED — YOU ruled these claims FALSE\nDo NOT re-raise them. If you believe a code change has invalidated the\n'
  + 'stated reason, you MUST cite the specific changed line that does so — a\nre-raise without that citation contradicts your own prior ruling.\n\n';

describe('buildRulingsBlock — when there is nothing to say', () => {
  it('is empty with no path, a missing file, unparseable JSON, no entries array or no entry for the pass', () => {
    assert.equal(buildRulingsBlock('', 'backend'), '');
    assert.equal(buildRulingsBlock(path.join(os.tmpdir(), 'no-such-ledger-file.json'), 'backend'), '');
    assert.equal(block([], 'backend', undefined, '{not json'), '');
    assert.equal(block([], 'backend', undefined, '{"entries":{}}'), '');
    assert.equal(block([e('t1', { pass: 'frontend' }), null, e('t2', { pass: 7 })]), '');
    assert.equal(block([e('', {}), e(5, {})]), '', 'an entry with no usable topicId cannot be referenced');
  });
  it('matches the pass case-insensitively and still renders beside a malformed entry', () => {
    const out = block([e('abc123def', { pass: 'Sustainability' }), e('', { pass: 'sustainability' })], 'sustainability');
    assert.match(out, /\[abc123\]/);
  });
});

describe('buildRulingsBlock — each group and its line', () => {
  it('renders one dismissal exactly: heading, short id, round, reason and scope', () => {
    assert.equal(block([e('abc123def456')]),
      `${HEAD}\n${DISMISSED_HEAD}- [abc123] "Cat" — YOU ruled DISMISSED R2. Reason: the guard exists. Scope: a.js, b.js\n`);
  });
  it('fills absent category, round, reason and files without throwing', () => {
    const out = block([{ topicId: 'abc123', pass: 'backend', adjudicationOutcome: 'dismissed' }]);
    assert.ok(out.includes('- [abc123] "(uncategorized)" — YOU ruled DISMISSED R?. Reason: . Scope: \n'), out);
  });
  it('renders a deferral as valid-but-out-of-scope and never as dismissed', () => {
    const out = block([e('def000', { ruling: 'defer', adjudicationOutcome: 'accepted', rulingRationale: 'pre-existing' })]);
    assert.ok(out.includes('### DEFERRED — YOU ruled these VALID but OUT OF SCOPE\n'));
    assert.ok(out.includes('- [def000] "Cat" — YOU ruled DEFERRED R2. Reason: pre-existing. Scope: a.js, b.js\n'));
    assert.ok(!out.includes('### DISMISSED'));
    assert.ok(!out.includes('### FIXED'));
  });
  it('a deferral that was since remediated reads FIXED, not DEFERRED', () => {
    for (const remediationState of ['fixed', 'verified']) {
      const out = block([e('fix000', { ruling: 'defer', adjudicationOutcome: 'accepted', remediationState })]);
      assert.ok(out.includes('- [fix000] "Cat" — FIXED R2. Scope: a.js, b.js\n'), out);
      assert.ok(!out.includes('### DEFERRED'));
    }
  });
  it('renders a severity adjustment with both severities', () => {
    const out = block([e('adj000', { adjudicationOutcome: 'severity_adjusted', originalSeverity: 'HIGH', severity: 'LOW' }),
      e('adj111', { adjudicationOutcome: 'severity_adjusted', resolvedRound: undefined })]);
    assert.ok(out.includes('### SEVERITY ADJUSTED (do not re-escalate)\n- [adj000] "Cat" — HIGH→LOW R2. Scope: a.js, b.js\n- [adj111] "Cat" — ?→? R?. Scope: a.js, b.js\n'), out);
  });
  it('leaves out a dismissal whose cited code is gone', () => {
    assert.equal(block([e('gone00')], 'backend', { staleTopicIds: new Set(['gone00']) }), HEAD);
  });
  it('orders dismissals newest round first, then by topic id', () => {
    const out = block([e('bbb111', { resolvedRound: 1 }), e('ccc222', { resolvedRound: 3 }), e('aaa333', { resolvedRound: 1 })]);
    assert.deepEqual([...out.matchAll(/- \[(\w+)\]/g)].map((m) => m[1]), ['ccc222', 'aaa333', 'bbb111']);
  });
  it('truncates a long reason on a word boundary, with its own budget per group', () => {
    const words = 'word '.repeat(100);
    const dismissed = block([e('long00', { rulingRationale: words })]);
    assert.ok(dismissed.includes(`Reason: ${'word '.repeat(60).trimEnd()} …. Scope:`), dismissed);
    const deferred = block([e('long11', { ruling: 'defer', adjudicationOutcome: 'accepted', rulingRationale: words })]);
    assert.ok(deferred.includes(`Reason: ${'word '.repeat(32).trimEnd()} …. Scope:`), deferred);
    assert.ok(block([e('long22', { rulingRationale: 'x'.repeat(400) })]).includes(`Reason: ${'x'.repeat(300)} …. Scope:`), 'one long token is cut inside');
    assert.ok(block([e('long33', { rulingRationale: 'y'.repeat(300) })]).includes(`Reason: ${'y'.repeat(300)}. Scope:`), 'exactly the budget is not truncated');
  });
});

describe('buildRulingsBlock — the caps say what they dropped', () => {
  it('lists five deferred, fixed and adjusted entries and counts the rest of the deferred', () => {
    const many = (n, over) => Array.from({ length: n }, (_, i) => e(`t${i}aaaa`, over));
    const deferred = block(many(7, { ruling: 'defer', adjudicationOutcome: 'accepted' }));
    assert.equal(deferred.match(/^- \[/gm).length, 5);
    assert.ok(deferred.includes('  ... and 2 more deferred items (see ledger)'));
    assert.ok(!block(many(5, { ruling: 'defer', adjudicationOutcome: 'accepted' })).includes('more deferred'));
    assert.equal(block(many(7, { adjudicationOutcome: 'accepted', remediationState: 'fixed' })).match(/^- \[/gm).length, 5);
    assert.equal(block(many(7, { adjudicationOutcome: 'severity_adjusted' })).match(/^- \[/gm).length, 5);
  });
  it('names the dismissals that did not fit, at most five of them, and stays under the cap', () => {
    const many = Array.from({ length: 40 }, (_, i) => e(`id${String(i).padStart(4, '0')}`, { rulingRationale: 'z'.repeat(250) }));
    const out = block(many);
    const shown = out.match(/^- \[/gm).length;
    assert.ok(out.length <= 2500, `${out.length}`);
    assert.ok(shown >= 1 && shown < 40);
    const ids = Array.from({ length: 5 }, (_, i) => `id${String(shown + i).padStart(4, '0')}`).join(', ');
    assert.ok(out.includes(`  ... and ${40 - shown} more dismissed items (${ids}, +${40 - shown - 5} more — see ledger)`), out);
  });
  it('drops a later group whole when it would not fit', () => {
    const big = Array.from({ length: 12 }, (_, i) => e(`id${i}xxxx`, { rulingRationale: 'z'.repeat(250) }));
    const fixed = Array.from({ length: 5 }, (_, i) => e(`fx${i}xxxx`, { adjudicationOutcome: 'accepted', remediationState: 'fixed', affectedFiles: [`${'p'.repeat(120)}.js`] }));
    const out = block([...big, ...fixed]);
    assert.ok(!out.includes('### FIXED'), out);
    assert.ok(out.length <= 2500);
  });
});

describe('buildR2SystemPrompt', () => {
  it('is the modifier, the rulings, a rule and the rubric, in that order', () => {
    assert.equal(buildR2SystemPrompt('RUBRIC', 'RULINGS'), `${R2_ROUND_MODIFIER}\n\nRULINGS\n\n---\n\nPASS RUBRIC (what to check):\nRUBRIC`);
  });
});
