/**
 * The trial's figures script (docs/plans/slim-instructions-trial.md §5.1, proof P11): a figure with too
 * few or missing records says so, and never reads as a pass.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  firstResults, baselineCount, judgeA2, sideOf, sessionFacts, judgeA4,
  flagsRuleOutCompact, classifyReview, judgeReviews, reviewCalls, wholeList,
} from '../docs/research/slim-instructions-trial/figures.mjs';

const run = (headSha, conclusion, createdAt) => ({ headSha, conclusion, createdAt });
const command = 'node scripts/gemini-review.mjs review plan.md t.json --mode code --out r.json';
const commits = (n, failed) => Array.from({ length: n }, (_, i) => ({ sha: `s${i}`, failed: i < failed }));

describe('CI counting', () => {
  it('takes each commit\'s first completed run and counts cancelled runs apart', () => {
    const got = firstResults([
      run('a', 'success', '2026-01-02'), run('a', 'failure', '2026-01-01'),
      run('b', 'cancelled', '2026-01-03'), run('c', 'cancelled', '2026-01-01'), run('c', 'success', '2026-01-02'),
      run('d', '', '2026-01-04'),
    ]);
    assert.equal(got.cancelled, 2);
    assert.deepEqual(got.commits.map((c) => [c.sha, c.failed]).sort(), [['a', true], ['c', false]]);
  });
  it('reproduces the baseline\'s own way of counting, inside its window', () => {
    const got = baselineCount([run('a', 'failure', '2026-01-02'), run('a', 'failure', '2026-01-03')], [run('b', 'success', '2026-01-02'), run('z', 'success', '2027-01-01')], { since: '2026-01-01', until: '2026-02-01' });
    assert.deepEqual(got, { failed: 1, commits: 2 });
  });
  it('refuses a list that may be cut short', () => {
    assert.throws(() => wholeList([1, 2], 2), /page limit/);
    assert.deepEqual(wholeList([1], 2), [1]);
  });
  it('A2 is not measured below its commit count, and stops at its limit', () => {
    assert.deepEqual(judgeA2(commits(39, 39)).first40, { state: 'not measured', have: 39, need: 40 });
    assert.equal(judgeA2(commits(40, 9)).first40.state, 'passed');
    assert.equal(judgeA2(commits(40, 10)).first40.state, 'stopped');
    assert.equal(judgeA2(commits(60, 13)).first60.state, 'stopped');
  });
  it('never guesses which side a commit was on', () => {
    assert.equal(sideOf('@./AGENTS.md\n'), 'full');
    assert.equal(sideOf('@./docs/reference/claude-slim-instructions.md\n'), 'slim');
    assert.equal(sideOf(null), 'unknown');
    assert.equal(sideOf('# nothing imported\n'), 'unknown');
  });
});

describe('sessions', () => {
  const files = (name) => ({ type: 'attachment', attachment: { type: 'instructions', files: [{ path: name }] } });
  const reply = (tokens, content = []) => ({ type: 'assistant', message: { usage: { input_tokens: tokens }, content } });
  it('reads the instructions, the first request and whole reads of AGENTS.md', () => {
    const got = sessionFacts([
      files('/r/docs/reference/claude-slim-instructions.md'),
      reply(90, [{ type: 'tool_use', name: 'Read', input: { file_path: '/r/AGENTS.md' } }]),
      reply(500, [{ type: 'tool_use', name: 'Edit', input: {} }]),
    ]);
    assert.deepEqual(got, { slim: true, firstRequest: 90, readWholeAgents: true, edited: true, startedAt: null });
  });
  it('a transcript without an instructions record is unknown, never slim', () => {
    assert.equal(sessionFacts([reply(1)]).slim, null);
  });
  it('A4 is not measured with too few slim sessions', () => {
    const got = judgeA4([{ slim: true, firstRequest: 1 }, { slim: null, firstRequest: 1 }]);
    assert.deepEqual(got, { state: 'not measured', slimSessions: 1, need: 10, unknown: 1 });
  });
});

describe('reviews', () => {
  it('a result that records its input is counted by it', () => {
    assert.deepEqual(classifyReview({ command, result: { verdict: 'APPROVE', _envelope: { inputProfile: 'compact' } }, output: '', switchPresent: true }), { group: 'compact', valid: true });
  });
  it('no result, died after the input line: the line says which input it was', () => {
    assert.deepEqual(classifyReview({ command, result: null, output: '  [final-review] input: compact — applies\nboom', switchPresent: true }), { group: 'compact', valid: false });
    assert.deepEqual(classifyReview({ command, result: null, output: '  [final-review] input: today — round 2\n', switchPresent: true }), { group: 'today', valid: false });
  });
  it('no result, died before the input line: a failed compact call unless its flags rule compact out', () => {
    assert.equal(classifyReview({ command, result: null, output: 'boom', switchPresent: true }).group, 'failed-compact');
    assert.equal(classifyReview({ command, result: null, output: 'boom', switchPresent: false }).group, 'today');
    assert.equal(classifyReview({ command: `${command} --round 2`, result: null, output: '', switchPresent: true }).group, 'today');
    assert.equal(flagsRuleOutCompact('gemini-review.mjs review p t --mode plan'), true);
    assert.equal(flagsRuleOutCompact(command), false);
  });
  it('too few reviews are not measured, and failed compact calls count against B3', () => {
    const few = judgeReviews([{ group: 'compact', valid: true, costUsd: 0.1 }]);
    assert.deepEqual([few.B3.state, few.B4.state, few.B2.state], ['not measured', 'not measured', 'not measured']);
    const ten = Array.from({ length: 10 }, (_, i) => ({ group: i < 2 ? 'failed-compact' : 'compact', valid: i >= 2 }));
    assert.equal(judgeReviews(ten).B3.state, 'stopped');
  });
  it('pairs each review call with its own output', () => {
    const entries = [
      { timestamp: '2027-01-02', cwd: '/r', message: { content: [{ type: 'tool_use', id: '1', input: { command } }] } },
      { message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'out' }] } },
    ];
    assert.deepEqual(reviewCalls(entries), [{ command, cwd: '/r', output: 'out' }]);
    assert.deepEqual(reviewCalls(entries, { since: '2027-02-01' }), []);
  });
});
