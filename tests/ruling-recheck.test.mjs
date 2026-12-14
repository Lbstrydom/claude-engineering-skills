import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { extractRulingAnchors, prepareRulingRecheck, formatRecheckBanner } from '../scripts/lib/audit/ruling-recheck.mjs';

const entry = (topicId, rationale, over = {}) => ({
  topicId, source: 'session', adjudicationOutcome: 'dismissed', affectedFiles: ['src/a.mjs'], rulingRationale: rationale, ...over,
});

function run(entries, files, over = {}) {
  return prepareRulingRecheck({
    ledger: { entries },
    inventory: { files: Object.keys(files), complete: true },
    readFile: (f) => files[f] ?? null,
    sizeOf: (f) => (f in files ? (files[f]?.length ?? 1) : null),
    env: {},
    ...over,
  });
}
const verdict = (e, files, over) => run([e], files, over).recheck(e);

describe('extractRulingAnchors', () => {
  it('takes backticked names, calls, paths and identifiers in order, without prose or stopwords', () => {
    const a = extractRulingAnchors('HIGH: `validateInput(x)` in src/a.mjs, then sanitize() and MAX_RETRY; `run the thing` is prose.');
    assert.deepEqual(a.map((x) => x.text), ['validateInput', 'src/a.mjs', 'sanitize', 'MAX_RETRY']);
    assert.equal(a.find((x) => x.text === 'MAX_RETRY').kind, 'heuristic');
    assert.equal(a.find((x) => x.text === 'src/a.mjs').isPath, true);
  });

  it('caps at eight', () => {
    assert.equal(extractRulingAnchors(Array.from({ length: 20 }, (_, i) => `\`name${i}x\``).join(' ')).length, 8);
  });
});

describe('prepareRulingRecheck', () => {
  it('yes when every anchor is still in the affected file', () => {
    const e = entry('t', '`guardInput` already checks `maxLen`');
    assert.equal(verdict(e, { 'src/a.mjs': 'guardInput maxLen' }).survives, 'yes');
  });

  it('no when the subject is gone from the whole repo, and marks the ruling stale', () => {
    const e = entry('t', '`guardInput` already checks `maxLen`');
    const r = run([e], { 'src/a.mjs': 'nothing here' });
    assert.equal(r.recheck(e).survives, 'no');
    assert.ok(r.staleTopicIds.has('t'));
  });

  it('follows moved code instead of calling it gone', () => {
    const e = entry('t', '`guardInput` handles it');
    const v = verdict(e, { 'src/a.mjs': 'x', 'src/b.mjs': 'export function guardInput(){}' });
    assert.equal(v.survives, 'uncertain');
    assert.match(v.evidence, /moved: guardInput -> src\/b\.mjs/);
  });

  it('a deleted affected file alone is not no', () => {
    const e = entry('t', '`guardInput` handles it');
    assert.equal(verdict(e, { 'src/c.mjs': 'guardInput' }).survives, 'uncertain');
  });

  it('a single heuristic anchor gone is uncertain; a single code anchor gone is no', () => {
    assert.equal(verdict(entry('t', 'guardInput handles it'), { 'src/a.mjs': 'x' }).survives, 'uncertain');
    assert.equal(verdict(entry('t', '`guardInput` handles it'), { 'src/a.mjs': 'x' }).survives, 'no');
  });

  it('no anchors, a partial inventory, an unreadable file and a spent budget are all uncertain', () => {
    const e = entry('t', '`guardInput` handles it');
    assert.equal(verdict(entry('u', 'this is fine'), { 'src/a.mjs': 'x' }).survives, 'uncertain');
    assert.equal(verdict(e, {}, { inventory: { files: [], complete: false } }).survives, 'uncertain');
    assert.equal(verdict(e, { 'src/a.mjs': null }).survives, 'uncertain');
    const spent = run([e], { 'src/a.mjs': 'x', 'src/b.mjs': 'y' }, { budget: { maxAnchors: 400, maxFiles: 1, maxBytes: 1e6, maxScanWork: 1e9 } });
    assert.equal(spent.recheck(e).survives, 'uncertain');
    assert.equal(spent.stats.budgetSpent, true);
  });

  it('never reads a file larger than the remaining byte budget', () => {
    const read = [];
    run([entry('t', '`guardInput`')], { 'src/a.mjs': 'x'.repeat(100) }, {
      readFile: (f) => { read.push(f); return ''; },
      budget: { maxAnchors: 400, maxFiles: 10, maxBytes: 10, maxScanWork: 1e9 },
    });
    assert.deepEqual(read, []);
  });

  it('path anchors are resolved against the inventory, not searched in file text', () => {
    const e = entry('t', 'see `src/gone.mjs`');
    assert.equal(verdict(e, { 'src/a.mjs': 'src/gone.mjs' }).survives, 'no');
  });

  it('binary assets never make absence unprovable', () => {
    const e = entry('t', '`guardInput` handles it');
    assert.equal(verdict(e, { 'src/a.mjs': 'x', 'img/logo.png': null }).survives, 'no');
  });

  it('a renamed path anchor is moved, not gone, and a suffix is not a match', () => {
    const v = verdict(entry('t', 'see `lib/auth.js`'), { 'src/a.mjs': 'x', 'fixtures/lib/auth.js': 'y' });
    assert.equal(v.survives, 'uncertain');
    assert.match(v.evidence, /moved: lib\/auth\.js -> fixtures\/lib\/auth\.js/);
  });

  it('keys verdicts by ruling text, so two stores sharing a topicId do not collide', () => {
    const live = entry('t', '`guardInput` handles it');
    const debt = { topicId: 't', source: 'debt', affectedFiles: ['src/a.mjs'], deferredRationale: '`otherThing` later' };
    const r = run([live, debt], { 'src/a.mjs': 'otherThing' });
    assert.deepEqual([r.recheck(live).survives, r.recheck(debt).survives], ['no', 'yes']);
  });

  it('files differing only in case are not confused', () => {
    const e = entry('t', '`guardInput` handles it', { affectedFiles: ['src/Auth.js'] });
    const r = run([e], { 'src/auth.js': 'guardInput', 'src/Auth.js': 'nothing' });
    assert.equal(r.recheck(e).survives, 'uncertain');
  });

  it('the kill switch turns it off', () => {
    const r = run([entry('t', '`x_y`')], {}, { env: { AUDIT_RULING_RECHECK: 'off' } });
    assert.equal(r.recheck, null);
    assert.equal(formatRecheckBanner(r.stats), 'Ruling re-check: off');
  });
});
