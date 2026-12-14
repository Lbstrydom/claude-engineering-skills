/** classifyBehind (scripts/lib/fleet/behind-class.mjs): the cases the real-git ship-batch suite cannot reach cheaply. Fake git. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyBehind } from '../scripts/lib/fleet/behind-class.mjs';

const [B0, M1, H, F] = ['b', 'a', 'c', 'f'].map((c) => c.repeat(40));
const gitOf = ({ mergeBase = B0, between = [M1], fetchOk = true, base = M1 } = {}) => (args) => {
  if (args[0] === 'fetch') return fetchOk ? { ok: true, stdout: '' } : { ok: false, reason: 'offline' };
  if (args[0] === 'rev-parse') return { ok: true, stdout: `${H}\n${base}\n` };
  if (args[0] === 'merge-base') return { ok: true, stdout: `${mergeBase}\n` };
  return { ok: true, stdout: between.join('\n') };
};
const classify = (git, { tip = M1, chain = [B0, M1] } = {}) => classifyBehind({
  deps: { git }, cwd: '.', run: { trainId: 't', remote: 'origin', base: 'main', policy: { baseChain: chain } }, s: { prNumber: 1 }, h: H, tip,
});

describe('classifyBehind', () => {
  it('only the chain\'s own commits since the merge-base is own-batch', () => assert.equal(classify(gitOf()).kind, 'own-batch'));
  it('a commit off the chain is foreign', () => assert.equal(classify(gitOf({ between: [M1, F] })).kind, 'foreign'));
  it('a base reset back to B0 is diverged, and is not called a foreign landing', () => {
    const r = classify(gitOf(), { tip: B0 });
    assert.equal(r.kind, 'diverged');
    assert.doesNotMatch(r.reason, /foreign|landed/);
  });
  it('a failed fetch and a moved ref are unmeasured', () => {
    assert.equal(classify(gitOf({ fetchOk: false })).kind, 'unmeasured');
    assert.equal(classify(gitOf({ base: F })).kind, 'unmeasured');
  });
});
