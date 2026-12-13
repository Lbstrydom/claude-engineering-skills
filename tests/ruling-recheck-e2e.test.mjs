/** Prompt stale set and suppression decide from one verdict, over a real temp repo. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { prepareAuditRecheck } from '../scripts/lib/audit/ruling-recheck.mjs';
import { suppressReRaises, buildRulingsBlock } from '../scripts/lib/ledger.mjs';

let dir; let previous;
const ledger = {
  version: 1,
  entries: [
    { topicId: 'gone01', source: 'session', adjudicationOutcome: 'dismissed', pass: 'backend', affectedFiles: ['a.mjs'], category: 'missing input validation', section: 'a.mjs', detailSnapshot: 'no input validation in handler', rulingRationale: '`validateBody` already checks it' },
    { topicId: 'kept01', source: 'session', adjudicationOutcome: 'dismissed', pass: 'backend', affectedFiles: ['b.mjs'], category: 'unbounded retry loop', section: 'b.mjs', detailSnapshot: 'retry loop has no upper bound', rulingRationale: '`maxRetries` bounds it' },
  ],
};
const finding = (file, category, detail) => ({ _primaryFile: file, _pass: 'backend', category, section: file, detail });
const findings = () => [
  finding('a.mjs', 'missing input validation', 'no input validation in handler'),
  finding('b.mjs', 'unbounded retry loop', 'retry loop has no upper bound'),
];

before(() => {
  previous = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recheck-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'export function handler(body) { return body; }\n');
  fs.writeFileSync(path.join(dir, 'b.mjs'), 'const maxRetries = 3;\n');
  execFileSync('git', ['add', 'a.mjs', 'b.mjs'], { cwd: dir });
  process.chdir(dir);
});
after(() => { process.chdir(previous); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

describe('ruling re-check, end to end', () => {
  it('releases the finding whose ruling subject is gone and keeps the other suppressed', () => {
    const { recheck, staleTopicIds, stats } = prepareAuditRecheck(ledger);
    assert.deepEqual([stats.no, stats.yes], [1, 1]);
    const r = suppressReRaises(findings(), ledger, { recheck });
    assert.deepEqual(r.kept.map((f) => f._priorRuling), [{ topicId: 'gone01', survives: 'no', evidence: 'subject gone: validateBody' }]);
    assert.deepEqual(r.suppressed.map((s) => [s.matchedTopic, s.rulingSurvives]), [['kept01', 'yes']]);
    assert.equal(r.reopenTelemetry.rulingStale, 1);

    const ledgerPath = path.join(dir, 'ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
    const block = buildRulingsBlock(ledgerPath, 'backend', [], { staleTopicIds });
    assert.ok(!block.includes('gone01'), block);
    assert.ok(block.includes('kept01'), block);
  });

  it('is byte-identical to the old behaviour without a re-check', () => {
    const r = suppressReRaises(findings(), ledger);
    assert.equal(r.kept.length, 0);
    assert.equal('rulingStale' in r.reopenTelemetry, false);
    assert.equal(r.suppressed.some((s) => 'rulingSurvives' in s), false);
  });
});
