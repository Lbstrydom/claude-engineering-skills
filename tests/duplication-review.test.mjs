/**
 * @fileoverview The review stage: egress checks, batching, exact-id validation and failure handling around an injected
 * reviewer. Sensitive-path egress seam: these tests land in the same commit as the code.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewPairs, validateDecisions } from '../scripts/lib/audit/duplication-review.mjs';
import { BudgetStopError } from '../scripts/lib/llm-budget.mjs';
import { PASS_PROMPTS } from '../scripts/lib/prompt-seeds.mjs';
import { fakePair } from './helpers/lookalike-pairs.mjs';

// The path gate resolves real files, so the paths the fixtures name exist.
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-review-'));
for (const f of ['src/a.mjs', 'src/b.mjs', 'secrets/key.mjs']) {
  fs.mkdirSync(path.dirname(path.join(REPO, f)), { recursive: true });
  fs.writeFileSync(path.join(REPO, f), 'function f() {}\n');
}
after(() => fs.rmSync(REPO, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
const usage = (n) => ({ input_tokens: n, cached_tokens: 1, output_tokens: 2, reasoning_tokens: 3, latency_ms: 4 });
const pairs = (n) => Array.from({ length: n }, (_, i) => fakePair({ id: `dup-${i}`, a: { name: `a${i}` }, b: { name: `b${i}` } }));
const keepAll = (ids, extra = {}) => ids.map((id) => ({ candidateId: id, decision: 'keep', severity: 'MEDIUM', rationale: `r-${id}`, ...extra }));
/** A reviewer that answers every batch with `decide(ids)` and records what it was sent. */
function reviewer(decide, sent = []) {
  let n = 0;
  return {
    sent,
    call: async (prompt, count) => {
      sent.push({ prompt, count });
      const ids = [...prompt.matchAll(/### Pair (\S+)/g)].map((m) => m[1]);
      const r = decide(ids, n++);
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

describe('validateDecisions', () => {
  it('names the problem for missing, duplicate and unknown ids, and for no answer', () => {
    assert.equal(validateDecisions(keepAll(['a', 'b']), ['a', 'b']), null);
    assert.equal(validateDecisions(keepAll(['a']), ['a', 'b']), 'missing id');
    assert.equal(validateDecisions(keepAll(['a', 'a']), ['a']), 'duplicate id');
    assert.equal(validateDecisions(keepAll(['a', 'z']), ['a']), 'unknown id');
    assert.equal(validateDecisions(null, ['a']), 'no decisions');
  });
});

describe('reviewPairs — batches', () => {
  it('sends 15 pairs per call, and keeps and drops by id', async () => {
    const r = reviewer((ids) => ({ decisions: ids.map((id, i) => ({ candidateId: id, decision: i % 2 ? 'drop' : 'keep', severity: 'HIGH', rationale: `r-${id}` })), usage: usage(10) }));
    const out = await reviewPairs(pairs(20), { repoRoot: REPO, callReviewer: r.call });
    assert.deepEqual(r.sent.map((s) => s.count), [15, 5]);
    assert.equal(out.calls, 2);
    assert.equal(out.kept.length + out.dropped.length, 20);
    assert.ok(out.kept.every((k) => k.severity === 'HIGH' && k.direct === false && k.rationale.startsWith('r-')));
    assert.ok(out.dropped.every((d) => d.rationale.startsWith('r-')));
    assert.deepEqual(out.unreviewed, []);
  });

  it('usage is the sum over every call, a failed one included', async () => {
    const r = reviewer((ids, n) => (n === 0 ? { decisions: keepAll(ids), usage: usage(10) } : { decisions: null, usage: usage(7) }));
    const out = await reviewPairs(pairs(20), { repoRoot: REPO, callReviewer: r.call });
    assert.equal(out.calls, 2);
    assert.deepEqual(out.usage, { input_tokens: 17, cached_tokens: 2, output_tokens: 4, reasoning_tokens: 6, latency_ms: 8 });
  });

  it('one failed batch leaves only its own pairs unreviewed; the other batch is kept', async () => {
    const r = reviewer((ids, n) => (n === 0 ? { decisions: keepAll(ids), usage: usage(1) } : { decisions: [], usage: usage(1) }));
    const out = await reviewPairs(pairs(20), { repoRoot: REPO, callReviewer: r.call });
    assert.equal(out.kept.length, 15);
    assert.deepEqual(out.unreviewed.map((p) => p.id), pairs(20).slice(15).map((p) => p.id));
  });

  // An answer that arrived but is not exact is asked for once more (2 calls); a thrown call or no reply is not (1 call).
  for (const [label, decide, calls] of [
    ['a missing id', (ids) => ({ decisions: keepAll(ids.slice(1)) }), 2],
    ['a duplicate id', (ids) => ({ decisions: keepAll([...ids, ids[0]]) }), 2],
    ['an unknown id', (ids) => ({ decisions: keepAll([...ids, 'dup-zzz']) }), 2],
    ['a thrown call', () => new Error('provider 429: key sk-secret'), 1],
    ['no reply', () => null, 1],
  ]) {
    it(`${label}, every time, fails the whole batch, never a partial result`, async () => {
      const out = await reviewPairs(pairs(3), { repoRoot: REPO, callReviewer: reviewer(decide).call });
      assert.equal(out.kept.length, 0);
      assert.equal(out.dropped.length, 0);
      assert.equal(out.unreviewed.length, 3);
      assert.equal(out.calls, calls);
    });
  }

  it('an inexact answer followed by an exact one is judged, and both calls count', async () => {
    const r = reviewer((ids, n) => (n === 0 ? { decisions: keepAll([...ids, 'dup-zzz']), usage: usage(5) } : { decisions: keepAll(ids), usage: usage(5) }));
    const out = await reviewPairs(pairs(3), { repoRoot: REPO, callReviewer: r.call });
    assert.equal(out.kept.length, 3);
    assert.deepEqual(out.unreviewed, []);
    assert.equal(out.calls, 2);
    assert.equal(out.usage.input_tokens, 10);
    assert.equal(r.sent[0].prompt, r.sent[1].prompt, 'the same batch is asked again');
  });

  it('a refused answer says why on stderr', async () => {
    const written = [];
    const orig = process.stderr.write;
    process.stderr.write = (s) => { written.push(String(s)); return true; };
    try {
      await reviewPairs(pairs(2), { repoRoot: REPO, callReviewer: reviewer((ids) => ({ decisions: keepAll([...ids, 'dup-zzz']) })).call });
    } finally { process.stderr.write = orig; }
    const lines = written.filter((s) => s.includes('reviewer reply refused'));
    assert.equal(lines.length, 2);
    assert.match(lines[0], /\(unknown id\) for 2 pair\(s\), attempt 1 of 2/);
  });
  it('control: the same batch with exact ids is judged', async () => {
    const out = await reviewPairs(pairs(3), { repoRoot: REPO, callReviewer: reviewer((ids) => ({ decisions: keepAll(ids) })).call });
    assert.equal(out.kept.length, 3);
    assert.deepEqual(out.unreviewed, []);
  });
});

describe('reviewPairs — identical copies are never sent', () => {
  it('an identical pair is kept as MEDIUM without a call; a similar pair beside it is sent', async () => {
    const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
    const same = fakePair({ id: 'dup-same', identical: true, overlap: 1 });
    const out = await reviewPairs([same, ...pairs(1)], { repoRoot: REPO, callReviewer: r.call });
    assert.equal(r.sent.length, 1);
    assert.ok(!r.sent[0].prompt.includes('dup-same'));
    const direct = out.kept.find((k) => k.pair.id === 'dup-same');
    assert.deepEqual([direct.direct, direct.severity, direct.rationale], [true, 'MEDIUM', null]);
  });
  it('only identical pairs: no call at all', async () => {
    const r = reviewer(() => { throw new Error('must not be called'); });
    const out = await reviewPairs([fakePair({ identical: true, overlap: 1 })], { repoRoot: REPO, callReviewer: r.call });
    assert.equal(out.calls, 0);
    assert.equal(out.kept.length, 1);
  });
});

describe('reviewPairs — egress (a leak ships credentials to a third-party LLM)', () => {
  it('a sensitive path is refused and never reaches the prompt', async () => {
    const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
    const bad = fakePair({ id: 'dup-bad', b: { path: 'secrets/key.mjs', excerpt: 'const k = 1;' } });
    const out = await reviewPairs([bad, ...pairs(1)], { repoRoot: REPO, callReviewer: r.call });
    assert.deepEqual(out.refused.map((p) => p.id), ['dup-bad']);
    assert.ok(!r.sent[0].prompt.includes('secrets/key.mjs') && !r.sent[0].prompt.includes('dup-bad'));
  });

  it('a secret-shaped excerpt is refused, not scrubbed and sent', async () => {
    const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
    const leak = fakePair({ id: 'dup-leak', a: { excerpt: 'const AWS_KEY = "AKIAABCDEFGHIJKLMNOP";\nfunction foo() {}' } });
    const out = await reviewPairs([leak], { repoRoot: REPO, callReviewer: r.call });
    assert.deepEqual(out.refused.map((p) => p.id), ['dup-leak']);
    assert.equal(r.sent.length, 0, 'nothing left to send, so no call');
  });

  it('control: a clean pair on clean paths is sent with both excerpts', async () => {
    const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
    const out = await reviewPairs(pairs(1), { repoRoot: REPO, callReviewer: r.call });
    assert.deepEqual(out.refused, []);
    assert.ok(r.sent[0].prompt.includes('src/a.mjs') && r.sent[0].prompt.includes('src/b.mjs'));
  });
});

describe('reviewPairs — what the reviewer is told', () => {
  const sentFor = async (over) => {
    const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
    await reviewPairs([fakePair(over)], { repoRoot: REPO, callReviewer: r.call });
    return r.sent[0].prompt;
  };
  it('names the test-helper and test-copies-production questions, and a copy edited since the base', async () => {
    assert.match(await sentFor({ pairClass: 'test-helper' }), /helper with logic/);
    assert.match(await sentFor({ pairClass: 'test-copies-production' }), /keep its own copy of code it should import/);
    assert.match(await sentFor({ diverged: true }), /near-identical before this change and only the changed copy was edited/);
    const plain = await sentFor({});
    assert.doesNotMatch(plain, /helper with logic|near-identical before|keep its own copy/);
  });
});

describe('reviewPairs — a failed call leaves its cause, and a budget stop ends the review', () => {
  const captureStderr = async (fn) => {
    const orig = process.stderr.write.bind(process.stderr);
    let text = '';
    process.stderr.write = (c) => { text += String(c); return true; };
    try { return { res: await fn(), text }; } finally { process.stderr.write = orig; }
  };

  it('writes the error name and message to stderr', async () => {
    const r = reviewer(() => Object.assign(new Error('deployment not found'), { name: 'LlmError' }));
    const { text } = await captureStderr(() => reviewPairs(pairs(2), { repoRoot: REPO, callReviewer: r.call }));
    assert.match(text, /reviewer call failed — LlmError: deployment not found/);
  });

  it('after a BudgetStopError no further batch is sent; the rest is unreviewed', async () => {
    const r = reviewer((ids, n) => (n === 0 ? new BudgetStopError('budget-exceeded', 'cap reached') : { decisions: keepAll(ids) }));
    const { res: out, text } = await captureStderr(() => reviewPairs(pairs(35), { repoRoot: REPO, callReviewer: r.call }));
    assert.equal(r.sent.length, 1, 'batches 2 and 3 were never sent');
    assert.equal(out.calls, 1);
    assert.equal(out.unreviewed.length, 35);
    assert.match(text, /BudgetStopError/);
  });

  it('control: an ordinary failure does not stop the later batches', async () => {
    const r = reviewer((ids, n) => (n === 0 ? new Error('boom') : { decisions: keepAll(ids) }));
    const { res: out } = await captureStderr(() => reviewPairs(pairs(35), { repoRoot: REPO, callReviewer: r.call }));
    assert.equal(r.sent.length, 3);
    assert.equal(out.kept.length, 20);
    assert.equal(out.unreviewed.length, 15);
  });
});

describe('the system prompt matches what can reach the reviewer', () => {
  it('has no rule for two test files (such a pair is never selected unless identical, and identical is never sent)', () => {
    const text = PASS_PROMPTS.duplication;
    assert.ok(text.includes('For a test and production code'), 'vacuous-pass guard: the test/production rule is still there');
    assert.doesNotMatch(text, /For two test files/);
  });
});

describe('reviewPairs — what a reply may say', () => {
  it('a decision other than keep or drop makes the whole batch unreviewed', async () => {
    const out = await reviewPairs(pairs(2), { repoRoot: REPO, callReviewer: reviewer((ids) => ({ decisions: keepAll(ids).map((d) => ({ ...d, decision: 'maybe' })) })).call });
    assert.equal(out.kept.length + out.dropped.length, 0);
    assert.equal(out.unreviewed.length, 2);
    assert.equal(validateDecisions(keepAll(['a']).map((d) => ({ ...d, decision: undefined })), ['a']), 'bad decision');
    assert.equal(validateDecisions(keepAll(['a']), ['a']), null, 'control');
  });

  it('batchSize falls back to the default unless it is a positive integer', async () => {
    for (const bad of [0, -3, 2.5, NaN, '4', null]) {
      const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
      await reviewPairs(pairs(20), { repoRoot: REPO, callReviewer: r.call, batchSize: bad });
      assert.deepEqual(r.sent.map((s) => s.count), [15, 5], `batchSize ${String(bad)}`);
    }
    const r = reviewer((ids) => ({ decisions: keepAll(ids) }));
    await reviewPairs(pairs(5), { repoRoot: REPO, callReviewer: r.call, batchSize: 2 });
    assert.deepEqual(r.sent.map((s) => s.count), [2, 2, 1], 'control: a valid size is honoured');
  });
});

describe('reviewPairs — error text is redacted before it is written', () => {
  it('a key-shaped string in the reviewer error never reaches stderr', async () => {
    const captureStderr = async (fn) => {
      const orig = process.stderr.write.bind(process.stderr);
      let text = '';
      process.stderr.write = (c) => { text += String(c); return true; };
      try { return { res: await fn(), text }; } finally { process.stderr.write = orig; }
    };
    // Built at run time: no secret-shaped literal is committed.
    const fakeKey = () => `${'AKIA'}${'ABCDEFGHIJKLMNOP'}`;
    
    const key = fakeKey();
    const r = reviewer(() => new Error(`provider said ${key}`));
    const { text } = await captureStderr(() => reviewPairs(pairs(1), { repoRoot: REPO, callReviewer: r.call }));
    assert.match(text, /reviewer call failed/, 'vacuous-pass guard: the line was written');
    assert.ok(!text.includes(key));
  });
});
