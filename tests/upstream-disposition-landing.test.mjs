/**
 * @fileoverview `upstream fix|wont-fix` says what its ledger write left behind
 * (plan: docs/plans/upstream-disposition-landing.md §2.3).
 *
 * The closing command writes the disposition entry into a COMMITTED file in the
 * closer's checkout. On 2026-10-10 nothing told the closer that the entry was
 * uncommitted, or that until it landed every push in the repo would trip the
 * reconcile gate. These tests pin three things: the envelope field
 * (`dispositionFile`), the landing assessment it carries, and the operator notice
 * keyed on BOTH outcomes. A failed store transition must never print commit
 * instructions (plan-audit R1 H1).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';

import { upstreamTransition } from '../scripts/lib/upstream/commands.mjs';
import { assessDispositionLanding } from '../scripts/lib/upstream/disposition-ledger.mjs';
import { upstreamCmd, renderDispositionFileNotice } from '../scripts/lib/cross-skill/commands/quality.mjs';

const ID = 'dddddddd-1111-4222-8333-444444444444';
const DISP = { kind: 'exempt', value: 'synthetic test reason' };
const ENTRY = { issueId: ID, state: 'wont_fix', disposition: DISP };

describe('assessDispositionLanding (pure)', () => {
  const read = (entries) => ({ status: 'read', entries, reason: null });
  it('true when the base carries the same state + disposition (recordedAt ignored)', () => {
    const r = assessDispositionLanding({ entry: ENTRY, baseLedger: read([{ ...ENTRY, recordedAt: 'whenever' }]) });
    assert.equal(r.landed, true);
  });
  it('false when the base lacks the entry', () => {
    assert.equal(assessDispositionLanding({ entry: ENTRY, baseLedger: read([]) }).landed, false);
  });
  it('false when the base carries a DIFFERENT disposition for the issue', () => {
    const r = assessDispositionLanding({
      entry: ENTRY, baseLedger: read([{ ...ENTRY, disposition: { kind: 'exempt', value: 'other' } }]),
    });
    assert.equal(r.landed, false);
    assert.match(r.reason, /DIFFERENT/);
  });
  it('false (determinate) when the base has no ledger at all', () => {
    assert.equal(assessDispositionLanding({ entry: ENTRY, baseLedger: { status: 'absent', entries: null } }).landed, false);
  });
  for (const status of ['unreadable', 'malformed']) {
    it(`null (unknown, never "no") when the base ledger is ${status}`, () => {
      assert.equal(assessDispositionLanding({ entry: ENTRY, baseLedger: { status, entries: null } }).landed, null);
    });
  }
});

describe('renderDispositionFileNotice (pure)', () => {
  const file = (over) => ({
    path: 'scripts/upstream-dispositions.json', outcome: 'pr-opened', prUrl: 'https://example.invalid/pr/7',
    branch: 'chore/x', base: 'origin/main', storeTransitioned: true, ...over,
  });
  it('success: names the PR, says nothing was written locally and that it is not auto-merged', () => {
    const text = renderDispositionFileNotice(file({}), ID).join('\n');
    assert.match(text, /https:\/\/example\.invalid\/pr\/7/);
    assert.match(text, /Nothing was written in this checkout/);
    assert.match(text, /Not auto-merged/);
    assert.doesNotMatch(text, /git add|git commit/, 'it never asks the closer to commit by hand');
    assert.doesNotMatch(text, /<[a-z]/i, 'PowerShell-safe: no angle-bracket placeholders');
  });
  it('a FAILED store transition says the PR was closed unmerged', () => {
    const text = renderDispositionFileNotice(file({ storeTransitioned: false, prState: 'closed' }), ID).join('\n');
    assert.match(text, /closed unmerged/);
  });
  it('a FAILED store transition whose PR could not be closed says to close it by hand, never to merge', () => {
    const text = renderDispositionFileNotice(file({ storeTransitioned: false, prState: 'close-failed' }), ID).join('\n');
    assert.match(text, /Do NOT merge/);
    assert.match(text, /gh pr close https:\/\/example\.invalid\/pr\/7/);
  });
  it('a THROWN store write leaves the draft and says how to settle it', () => {
    const text = renderDispositionFileNotice(file({ storeTransitioned: false, prState: 'draft-ambiguous' }), ID).join('\n');
    assert.match(text, /UNKNOWN/);
    assert.match(text, /gh pr ready/);
  });
  it('silent when origin/main already carries the entry, or nothing was landed', () => {
    assert.deepEqual(renderDispositionFileNotice(file({ outcome: 'already-landed', prUrl: null, branch: null }), ID), []);
    assert.deepEqual(renderDispositionFileNotice(null, ID), []);
  });
});

describe('upstreamTransition + the dispatcher (landing is injected)', () => {
  const landed = { outcome: 'pr-opened', prUrl: 'https://example.invalid/pr/7', branch: 'chore/x', path: 'scripts/upstream-dispositions.json', base: 'origin/main' };
  const settled = [];
  const close = ({ transitionFn, landFn, finalizeFn }) => upstreamTransition({
    repoRoot: os.tmpdir(), id: ID, to: 'wont_fix', note: 'reason', disposition: 'exempt:synthetic test reason',
    storeFingerprint: null, transitionFn, landFn,
    finalizeFn: finalizeFn ?? (({ storeOk }) => { settled.push(storeOk); return { prState: storeOk ? 'ready' : 'closed' }; }),
  });

  it('envelope carries dispositionFile with the PR, and the store was transitioned', async () => {
    const res = await close({ transitionFn: async () => ({ ok: true }), landFn: async () => landed });
    assert.equal(res.ok, true);
    assert.equal(res.dispositionFile.prUrl, landed.prUrl);
    assert.equal(res.dispositionFile.storeTransitioned, true);
    assert.equal(res.dispositionFile.prState, 'ready');
  });

  it('the draft PR is readied only AFTER the store agrees, and closed when it does not', async () => {
    settled.length = 0;
    await close({ transitionFn: async () => ({ ok: true }), landFn: async () => landed });
    await close({ transitionFn: async () => ({ ok: false, error: 'x' }), landFn: async () => landed });
    assert.deepEqual(settled, [true, false]);
  });

  it('a ready-failure after the store closed throws LANDING_FAILED (never a silent success)', async () => {
    await assert.rejects(
      () => close({ transitionFn: async () => ({ ok: true }), landFn: async () => landed,
        finalizeFn: () => { const e = new Error('gh pr ready failed'); e.code = 'LANDING_FAILED'; throw e; } }),
      (err) => err.code === 'LANDING_FAILED',
    );
  });

  it('the landing is asked for the redacted, uuid-keyed entry', async () => {
    let seen;
    await close({ transitionFn: async () => ({ ok: true }), landFn: async (a) => { seen = a.entry; return landed; } });
    assert.deepEqual(seen, { issueId: ID, state: 'wont_fix', disposition: DISP, storeFingerprint: null });
  });

  it('a landing failure throws BEFORE the store is touched (never closed-in-store with no landed entry)', async () => {
    let reached = false;
    await assert.rejects(
      () => close({
        transitionFn: async () => { reached = true; return { ok: true }; },
        landFn: async () => { const e = new Error('gh pr create failed'); e.code = 'LANDING_FAILED'; throw e; },
      }),
      (err) => err.code === 'LANDING_FAILED',
    );
    assert.equal(reached, false);
  });

  it('a failed store transition after the PR opened is storeTransitioned: false, message kept', async () => {
    const res = await close({ transitionFn: async () => ({ ok: false, error: 'store unreachable' }), landFn: async () => landed });
    assert.equal(res.ok, false);
    assert.equal(res.dispositionFile.storeTransitioned, false);
    const thrown = await close({ transitionFn: async () => { throw new Error('connection reset'); }, landFn: async () => landed,
      finalizeFn: ({ ambiguous }) => ({ prState: ambiguous ? 'draft-ambiguous' : 'closed' }) });
    assert.equal(thrown.error, 'connection reset');
    assert.equal(thrown.dispositionFile.storeTransitioned, false);
    assert.equal(thrown.dispositionFile.prState, 'draft-ambiguous', 'a thrown write is ambiguous: the PR is not closed');
  });

  it('`ack` lands nothing and carries no dispositionFile', async () => {
    const res = await upstreamTransition({
      repoRoot: os.tmpdir(), id: ID, to: 'acknowledged', storeFingerprint: null, transitionFn: async () => ({ ok: true }),
      landFn: async () => { throw new Error('must not be called'); },
    });
    assert.equal(res.dispositionFile, undefined);
  });

  const ctxFor = (transitionResult, landDispositionEntry) => ({
    verb: 'wont-fix',
    cloud: { enabled: false },
    flag: (name) => ({ id: ID, note: 'reason', disposition: 'exempt:synthetic test reason' })[name] ?? null,
    hasFlag: () => false,
    resolveScope: async () => ({ kind: 'none' }),
    deps: { transitionUpstreamIssue: async () => transitionResult, landDispositionEntry, finalizeLanding: ({ storeOk }) => ({ prState: storeOk ? 'ready' : 'closed' }) },
  });
  async function captureStderr(fn) {
    let err = '';
    const orig = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => { err += chunk; return orig.call(process.stderr, chunk, ...rest); };
    try { return { out: await fn(), err: () => err }; } catch (e) { return { thrown: e, err: () => err }; } finally {
      process.stderr.write = orig;
    }
  }

  it('dispatcher: a successful close prints the PR notice', async () => {
    const { out, thrown, err } = await captureStderr(() => upstreamCmd(ctxFor({ ok: true }, async () => landed)));
    assert.equal(thrown, undefined, thrown?.message);
    assert.equal(out.dispositionFile.prUrl, landed.prUrl);
    assert.match(err(), /example\.invalid\/pr\/7/);
  });

  it('dispatcher: a landing failure surfaces as LANDING_FAILED, not a bare EXCEPTION', async () => {
    const { thrown } = await captureStderr(() => upstreamCmd(ctxFor({ ok: true }, async () => {
      const e = new Error('git push failed'); e.code = 'LANDING_FAILED'; throw e;
    })));
    assert.equal(thrown?.code, 'LANDING_FAILED');
  });

  it('dispatcher: a FAILED store close keeps its error and tells the closer not to merge the PR', async () => {
    const { thrown, err } = await captureStderr(() => upstreamCmd(ctxFor({ ok: false, error: 'store unreachable' }, async () => landed)));
    assert.ok(thrown);
    assert.match(thrown.message, /store unreachable/);
    assert.match(err(), /closed unmerged/);
  });
});
