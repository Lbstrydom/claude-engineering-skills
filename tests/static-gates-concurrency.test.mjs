/**
 * @fileoverview The required `static-gates` check must never end up CANCELLED by a body edit (#625, 2026-12-06).
 *
 * A push and a PR-body edit fire `synchronize` and `edited` in the same second. In one shared per-ref concurrency group
 * with cancel-in-progress, the cancelled run could be the LAST `static-gates` check on the head, and the required check
 * then read "cancelled" with everything green. `edited` must stay (the budget second-crossing step reads the PR body),
 * so an `edited` run gets its own group: it never cancels, and is never cancelled by, a code run.
 *
 * The group expression is EVALUATED here for each event (GitHub's `&&`/`||`/`==`/string-literal subset is JS-compatible),
 * so the proof is on the computed groups, not on the YAML text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const WORKFLOWS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows');
const load = (name) => parse(fs.readFileSync(path.join(WORKFLOWS, name), 'utf8'));

/** Evaluate a `${{ expr }}` template made only of the supported subset; anything else throws (fail closed). */
function evaluate(template, ctx) {
  const m = /^(.*?)\$\{\{(.*)\}\}$/s.exec(String(template).trim());
  if (!m) return String(template);
  const expr = m[2];
  if (/[;`\\]|=>|\bfunction\b|\bconstructor\b|\brequire\b|\bprocess\b/.test(expr)) throw new Error(`unsupported expression: ${expr}`);
  const format = (f, ...a) => f.replace(/\{(\d+)\}/g, (_, i) => String(a[Number(i)]));
  // eslint-disable-next-line no-new-func
  return m[1] + new Function('github', 'format', `return (${expr});`)(ctx, format);
}

const ev = (event_name, action, ref, run_id) => ({ event_name, ref, run_id, event: { action } });
const wf = load('static-gates.yml');
const group = (g) => evaluate(wf.concurrency.group, g);
const cancels = (g) => evaluate(String(wf.concurrency['cancel-in-progress']), g) === 'true' || evaluate(String(wf.concurrency['cancel-in-progress']), g) === true;

describe('static-gates concurrency', () => {
  const REF = 'refs/pull/625/merge';

  it('keeps `edited` (the budget step reads the PR body) and still triggers on code changes', () => {
    assert.ok(wf.on.pull_request.types.includes('edited'));
    for (const t of ['opened', 'synchronize', 'reopened']) assert.ok(wf.on.pull_request.types.includes(t), t);
  });

  it('a body edit and a push land in DIFFERENT groups: neither can cancel the other', () => {
    const sync = group(ev('pull_request', 'synchronize', REF, '1'));
    const edit = group(ev('pull_request', 'edited', REF, '2'));
    assert.notEqual(sync, edit, `both computed ${sync}`);
  });

  it('negative control: the old expression put them in ONE group (the defect, reproduced)', () => {
    const old = "static-gates-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}";
    assert.equal(evaluate(old, ev('pull_request', 'synchronize', REF, '1')), evaluate(old, ev('pull_request', 'edited', REF, '2')));
  });

  it('runs of the SAME kind still supersede each other (two pushes share a group, two edits share a group)', () => {
    assert.equal(group(ev('pull_request', 'synchronize', REF, '1')), group(ev('pull_request', 'opened', REF, '3')));
    assert.equal(group(ev('pull_request', 'edited', REF, '2')), group(ev('pull_request', 'edited', REF, '4')));
    assert.ok(cancels(ev('pull_request', 'synchronize', REF, '1')));
    assert.ok(cancels(ev('pull_request', 'edited', REF, '2')));
  });

  it('different PRs never share a group', () => {
    assert.notEqual(group(ev('pull_request', 'synchronize', 'refs/pull/1/merge', '1')), group(ev('pull_request', 'synchronize', 'refs/pull/2/merge', '1')));
    assert.notEqual(group(ev('pull_request', 'edited', 'refs/pull/1/merge', '1')), group(ev('pull_request', 'edited', 'refs/pull/2/merge', '1')));
  });

  it('every push to main keeps its own group and is never cancelled (unchanged)', () => {
    assert.notEqual(group(ev('push', undefined, 'refs/heads/main', '10')), group(ev('push', undefined, 'refs/heads/main', '11')));
    assert.equal(cancels(ev('push', undefined, 'refs/heads/main', '10')), false);
  });
});

describe('full-suite does not have the same shape', () => {
  const full = load('full-suite.yml');
  it('does not trigger on `edited`, so a body edit never starts (or cancels) a full-suite run', () => {
    const types = full.on.pull_request?.types;
    assert.ok(types === undefined || !types.includes('edited'), 'default pull_request types are opened, synchronize, reopened');
  });
});
