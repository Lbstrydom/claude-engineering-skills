/**
 * Gate contract: skills/audit-code/gate-contract.json id `post-cap-delta-off-by-default`.
 *
 * Post-cap audit-delta routing (docs/plans/post-cap-audit-delta-routing.md): the opt-in reader, the six-way decision,
 * the card lines and the delta-outcome mapping. Each guard is asserted in both directions.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  POST_CAP_DELTA_CONFIG, readPostCapPolicy, decidePostCapRoute, renderPostCapCardLines, routeEnvelope, mapDeltaOutcome, resolveRepoRoot,
} from '../scripts/lib/audit/post-cap-route.mjs';
import { assembleCard, renderStructuralCard } from '../scripts/lib/audit/structural-card.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ces-postcap-'));
const writePolicy = (root, text) => { fs.mkdirSync(path.join(root, '.audit-loop'), { recursive: true }); fs.writeFileSync(path.join(root, POST_CAP_DELTA_CONFIG), text); };

describe('readPostCapPolicy', () => {
  it('absent file: off, source absent', () => assert.deepEqual(readPostCapPolicy({ root: tmp() }), { enabled: false, source: 'absent' }));
  it('{"enabled":true} opts in; false is an explicit off', () => {
    const r = tmp(); writePolicy(r, '{"enabled": true}');
    assert.deepEqual(readPostCapPolicy({ root: r }), { enabled: true, source: 'config' });
    writePolicy(r, '{"enabled": false}');
    assert.deepEqual(readPostCapPolicy({ root: r }), { enabled: false, source: 'config' });
  });
  for (const [name, text] of [['empty object', '{}'], ['unknown key', '{"enabled":true,"x":1}'], ['string value', '{"enabled":"yes"}'], ['malformed json', '{nope']]) {
    it(`${name}: OFF and says why (fail closed, never silent)`, () => {
      const r = tmp(); writePolicy(r, text);
      const p = readPostCapPolicy({ root: r });
      assert.equal(p.enabled, false);
      assert.equal(p.source, 'invalid');
      assert.match(p.error, /post-cap-delta\.json/);
    });
  }
  it('a policy path that is not a regular file is invalid, never read or hung on (R5 M2)', () => {
    const r = tmp(); fs.mkdirSync(path.join(r, POST_CAP_DELTA_CONFIG), { recursive: true });
    const p = readPostCapPolicy({ root: r });
    assert.deepEqual([p.enabled, p.source], [false, 'invalid']);
  });
  it('an oversized policy file is refused without being read whole (R1 M1)', () => {
    const r = tmp(); writePolicy(r, JSON.stringify({ enabled: true, _description: 'x'.repeat(20000) }));
    const p = readPostCapPolicy({ root: r });
    assert.deepEqual([p.enabled, p.source], [false, 'invalid']); assert.match(p.error, /limit/);
  });
  it('resolveRepoRoot from a subdirectory of a repo finds the repo root', () => {
    const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
    assert.equal(path.resolve(resolveRepoRoot(here)), path.resolve(resolveRepoRoot(path.dirname(here))));
  });
});

const ON = { enabled: true, source: 'config' };
const ev = (o = {}) => ({ runId: 'run-12345678', auditedSha: 'a'.repeat(40), auditedTree: 't1', auditedBranch: 'feat', ts: '2026-12-06T09:00:00Z', ...o });
const facts = (o = {}) => ({ headSha: 'b'.repeat(40), headTree: 't2', branch: 'feat', sidRunId: 'run-12345678', sidAuditedSha: 'a'.repeat(40), capped: true, ...o });

describe('decidePostCapRoute: all seven actions', () => {
  it('off: absent and invalid policy, distinct codes', () => {
    assert.equal(decidePostCapRoute({ policy: { enabled: false, source: 'absent' }, evidence: ev(), facts: facts() }).code, 'NOT_OPTED_IN');
    const d = decidePostCapRoute({ policy: { enabled: false, source: 'invalid', error: 'boom' }, evidence: ev(), facts: facts() });
    assert.equal(d.code, 'POLICY_INVALID'); assert.match(d.reason, /boom/);
  });
  it('unresolved: detached HEAD, missing tree, no SID result', () => {
    for (const bad of [{ branch: null }, { headTree: null }, { headSha: null }]) assert.equal(decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts(bad) }).code, 'UNRESOLVED_GIT_STATE');
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts({ sidRunId: null }) }).code, 'NO_SID_RESULT');
  });
  it('no-evidence: no marker / no auditedSha', () => {
    assert.equal(decidePostCapRoute({ policy: ON, evidence: null, facts: facts() }).action, 'no-evidence');
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev({ auditedSha: null }), facts: facts() }).action, 'no-evidence');
  });
  it('no-evidence: a malformed marker is refused even when everything else matches (R1 H1/H3: no unvalidated nothing-after-audit)', () => {
    const same = { headSha: 'a'.repeat(40), headTree: 't1' };
    for (const bad of [{ ts: undefined }, { ts: 'not a time' }, { runId: 'x' }, { auditedTree: '' }, { auditedSha: 'abc' }]) {
      const d = decidePostCapRoute({ policy: ON, evidence: ev(bad), facts: facts({ ...same, sidRunId: bad.runId ?? 'run-12345678', sidAuditedSha: bad.auditedSha ?? 'a'.repeat(40) }) });
      assert.equal(d.action, 'no-evidence', JSON.stringify(bad));
    }
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts(same) }).action, 'nothing');
  });
  it('not-capped: a matching audit that never stopped at a cap is not routed (R1 H4)', () => {
    const d = decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts({ capped: false }) });
    assert.deepEqual([d.action, d.code], ['not-capped', 'NOT_AT_CAP']);
  });
  it('foreign-evidence: a later audit overwrote the marker (run id or sha differs from the SID result) / wrong branch', () => {
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev({ runId: 'run-other-999' }), facts: facts() }).code, 'EVIDENCE_RUN_MISMATCH');
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev({ auditedSha: 'c'.repeat(40) }), facts: facts() }).code, 'EVIDENCE_RUN_MISMATCH');
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev({ auditedBranch: 'main' }), facts: facts() }).code, 'EVIDENCE_BRANCH_MISMATCH');
  });
  it('nothing: only when sha AND tree equal the audited ones; a same-sha different tree is a delta', () => {
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts({ headSha: 'a'.repeat(40), headTree: 't1' }) }).action, 'nothing');
    assert.equal(decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts({ headSha: 'a'.repeat(40), headTree: 'tX' }) }).action, 'delta');
  });
  it('delta: from is the marker sha', () => {
    const d = decidePostCapRoute({ policy: ON, evidence: ev(), facts: facts() });
    assert.deepEqual([d.action, d.from, d.runId], ['delta', 'a'.repeat(40), 'run-12345678']);
  });
});

describe('exit contract', () => {
  it('routeEnvelope: off/foreign 2, unresolved/no-evidence 1, nothing 0 ok', () => {
    const exit = (policy, evidence, f) => routeEnvelope(decidePostCapRoute({ policy, evidence, facts: f }));
    assert.equal(exit({ enabled: false, source: 'absent' }, ev(), facts()).exitCode, 2);
    assert.equal(exit(ON, ev({ runId: 'run-other-999' }), facts()).exitCode, 2);
    assert.equal(exit(ON, ev(), facts({ branch: null })).exitCode, 1);
    assert.equal(exit(ON, null, facts()).exitCode, 1);
    assert.equal(exit(ON, ev(), facts({ capped: false })).exitCode, 2);
    const n = exit(ON, ev(), facts({ headSha: 'a'.repeat(40), headTree: 't1' }));
    assert.deepEqual([n.exitCode, n.envelope.ok, n.envelope.code], [0, true, 'NOTHING_AFTER_AUDIT']);
  });
  it('mapDeltaOutcome: every runDelta outcome, and the Audit-Delta note reaches stderr only on a PASS', () => {
    const pass = mapDeltaOutcome({ code: 'PASS', exitCode: 0, note: 'Audit-Delta: PASS x' });
    assert.deepEqual([pass.exitCode, pass.envelope.ok, pass.stderr], [0, true, ['Audit-Delta: PASS x']]);
    assert.equal(mapDeltaOutcome({ code: 'ELIGIBLE', exitCode: 0 }).envelope.ok, true);
    const ref = mapDeltaOutcome({ code: 'REFUSED', exitCode: 2, refusals: [{ code: 'DELTA_OVER_SIZE', detail: 'big', paths: ['a'] }] });
    assert.deepEqual([ref.exitCode, ref.envelope.ok], [2, false]);
    assert.match(ref.stderr[0], /REFUSED DELTA_OVER_SIZE: big \[a\]/);
    assert.ok(!ref.stderr.some((l) => l.startsWith('Audit-Delta:')));
    for (const [code, exitCode] of [['UNMEASURED', 3], ['FAIL', 5], ['ERROR', 1]]) {
      const m = mapDeltaOutcome({ code, exitCode, error: 'e' });
      assert.deepEqual([m.exitCode, m.envelope.ok, m.stderr], [exitCode, false, []]);
    }
  });
});

describe('card lines', () => {
  const card = (mode, postCapDelta) => assembleCard({ sid: 's', mode, round: 7, planFile: null, caps: { soft: 6, absolute: 8 }, audit: null, sources: {}, postCapDelta });
  it('code mode prints the line for each policy state', () => {
    assert.match(renderStructuralCard(card('code', ON)), /After a STOP: commits after the audited sha → node scripts\/audit-delta\.mjs --post-cap --sid "\$SID" --plan "\$PLAN_FILE"/);
    assert.match(renderStructuralCard(card('code', { enabled: false, source: 'absent' })), /post-cap delta routing is OFF for this repo/);
    assert.match(renderStructuralCard(card('code', { enabled: false, source: 'invalid', error: 'bad file' })), /UNREADABLE \(bad file\)/);
  });
  it('plan mode prints none (no commits to route)', () => {
    assert.doesNotMatch(renderStructuralCard(card('plan', null)), /After a STOP/);
  });
  it('lines carry no angle-bracket placeholders', () => {
    for (const p of [ON, { enabled: false, source: 'absent' }]) assert.doesNotMatch(renderPostCapCardLines(p).join(' '), /<[a-z-]+>/);
  });
});
