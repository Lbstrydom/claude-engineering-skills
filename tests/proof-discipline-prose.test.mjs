/**
 * @fileoverview The proof-discipline rules live in prose a model follows, so nothing
 * type-checks them. Pin that each rule is still present where its reader looks.
 * Fleet proposals d597 (proof plan), 9df4 (pivot rule), 1326 (evidence status words).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

describe('proof-discipline prose contracts', () => {
  it('chip preamble requires a PROOF PLAN before code, and evidence-backed status words', () => {
    const t = read('skills/fleet/references/chip-preamble.md');
    assert.match(t, /^PROOF PLAN\. Before any code, write ONE line/m);
    for (const kind of ['red test', 'source', 'repeatable calculation']) assert.ok(t.includes(kind), kind);
    assert.match(t, /^FINAL REPORT\..*against\s+your PROOF PLAN/ms);
    assert.match(t, /^STATUS WORDS\..*every mid-task note/ms);
    for (const artifact of ['commit sha', 'CI run id', 'test count']) assert.ok(t.includes(artifact), artifact);
  });

  it('coordination rule 17 makes a relay carry the artifact', () => {
    const t = read('skills/fleet/references/coordination.md');
    const rule = t.match(/^17\. \*\*Status words carry their artifact\.\*\*.*$/m);
    assert.ok(rule, 'rule 17 present');
    assert.match(rule[0], /unverified/);
    assert.match(read('skills/fleet/references/coordination-rationale.md'), /^## Rule 17 /m);
  });

  it('/plan asks for a proof oracle outside the frontend criteria', () => {
    const t = read('skills/plan/SKILL.md');
    assert.match(t, /\*\*Proof plan\*\* \(every scope\)/);
    assert.ok(t.includes('references/proof-oracle.md'));
    const ref = read('skills/plan/references/proof-oracle.md');
    for (const must of ['red test', 'check against the source', 'repeatable calculation', 'Pass condition', 'Evidence', 'must be able to fail', 'negative control']) {
      assert.ok(ref.includes(must), must);
    }
  });

  // docs/plans/three-small-instruction-changes.md
  it('change 1: a plan opens with outcomes, and someone else checks each before the backend skip', () => {
    const ref = read('skills/plan/references/proof-oracle.md');
    for (const must of ['one to three outcomes in plain words', 'real use', 'judged example', 'Someone other than the builder checks', 'not checked - <what blocked it>', 'touch outcome']) {
      assert.ok(ref.includes(must), must);
    }
    assert.doesNotMatch(ref, /reads the plan's proof lines/);
    assert.match(read('skills/plan/references/phase-6-document.md'), /type of work and one to three outcomes in plain words/);
    assert.match(read('skills/audit-plan/references/triage-rubrics.md'), /^- \*\*Outcomes\*\*.*met while the user is still unhappy/m);
    assert.match(read('skills/fleet/references/chip-preamble.md'), /^PROOF PLAN\.(?:(?!\n\n)[\s\S])*another session or subagent checks them/m);
    for (const kind of ['real use', 'judged example', "/plan's proof-oracle.md"]) {
      assert.ok(read('skills/fleet/references/chip-preamble.md').includes(kind), `chip preamble: ${kind}`);
    }
    const step = read('skills/cycle/references/persona-step.md');
    const outcomes = step.indexOf("**First, the plan's outcomes, any scope**");
    assert.ok(outcomes >= 0, 'outcomes paragraph present');
    assert.ok(outcomes < step.indexOf('the plan scope is `backend` only'), 'outcomes come before the backend skip');
    assert.match(step, /`--no-persona` does not skip this/);
    assert.match(read('skills/cycle/SKILL.md'), /^## Step 5 — Outcomes;/m);
  });

  it('change 2: a new check or stored write ships with a fail-once test', () => {
    const t = read('AGENTS.md');
    assert.match(t, /\*\*Every new check or stored write ships with a test that makes it fail once\*\*/);
    assert.match(t, /a log line is not enough/);
    assert.match(read('skills/audit-code/references/guard-proof.md'), /new check or write where AGENTS\.md asks for a fail-once test/);
  });

  it('change 3: pieces under about 500 changed lines, as guidance', () => {
    const t = read('skills/plan/references/phase-6-document.md');
    assert.match(t, /\*\*Aim for pieces under about 500 changed lines\*\*/);
    assert.match(t, /Guidance, never a gate\./);
  });

  it('a big change says what is hardest to undo and what was decided, and the app has a run skill', () => {
    const ref = read('skills/plan/references/proof-oracle.md');
    for (const must of ['Hardest to undo: <', 'Decided without you: <', 'run-and-test skill', '`git add -f`']) {
      assert.ok(ref.includes(must), must);
    }
    assert.match(read('README.md'), /teach the agent to run your app, once/);
  });

  it('/audit-code pivots after 3 recurring rounds without moving the cap or stability test', () => {
    const t = read('skills/audit-code/SKILL.md');
    assert.match(t, /recurs 3 rounds running \| \*\*Pivot\*\*/);
    assert.ok(t.includes('references/pivot-rule.md'));
    // The soft cap is still 6. The sentence now also states the absolute cap (8) and that openai-audit enforces both
    // (docs/plans/audit-round-cap-structural-or-stop.md); the numbers themselves are pinned to AUDIT_ROUND_CAPS by
    // tests/audit-round-cap-prose.test.mjs.
    assert.ok(t.includes('**Max 6 rounds for code audits, 8 absolute'), 'cap unchanged (6 soft, now with the absolute cap)');
    assert.match(t, /Threshold met, 0 new, 2\/2 stable \| \*\*CONVERGED\*\*/, 'convergence unchanged');
    const ref = read('skills/audit-code/references/pivot-rule.md');
    for (const must of ['2026-10-18', 'B3c', 'baseline-permissions']) assert.ok(ref.includes(must), must);
    const section = (md, h) => md.split(/^## /m).find((b) => b.startsWith(h)) || '';
    const trigger = section(ref, 'Trigger (mechanical)');
    assert.ok(trigger, 'Trigger section present');
    assert.match(trigger, /N-2, N-1 and N/);
    assert.match(trigger, /accepted/);
    assert.match(trigger, /sameConcernAs/);
    const action = section(ref, 'Action');
    assert.ok(action, 'Action section present');
    assert.match(action, /Do not start round N\+1/);
    assert.match(action, /different\s+designs/);
    assert.match(action, /new audit run/);
    assert.match(action, /same ledger file/);
    assert.match(action, /6-round cap/);
  });
});
