/**
 * Switch B (docs/plans/slim-instructions-trial.md §3.2, proofs P4 to P7): the compact final-review
 * input is the tested one, applies only where it was tested, and without the switch file nothing
 * changes. No model calls: the Gemini client is a fake that records the request.
 */
process.env.FINAL_REVIEW_MODEL = 'gemini-4-neon';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from '../scripts/lib/child-process.mjs';
import { getSyncClosure } from '../scripts/lib/sync-inventory.mjs';
import { sourceRelToDestRel } from '../scripts/lib/sync-path-map.mjs';

const GOLDEN = JSON.parse(fs.readFileSync(new URL('./fixtures/final-review-input/compact-golden.json', import.meta.url), 'utf8'));
const { runFinalReview, runReviewWithRetry, runAdjudicatorOnlyReview } = await import('../scripts/gemini-review.mjs');
const { resolveInputProfile, inputProfileLine, SWITCH_FILE } = await import('../scripts/lib/final-review/input-profile.mjs');

const SWITCH = { version: 1, profile: 'compact', models: ['gemini-4-neon'], projectFacts: GOLDEN.projectFacts };
const COMPACT = { profile: 'compact', projectFacts: GOLDEN.projectFacts, reason: 'test' };
const BRIEF = GOLDEN.today.projectContext;
const REVIEW = JSON.stringify({
  verdict: 'APPROVE',
  deliberation_quality: { claude_bias_detected: false, gpt_false_positive_count: 0, deliberation_was_fair: true, quality_summary: 'ok' },
  new_findings: [], wrongly_dismissed: [], over_engineering_flags: [], architectural_coherence: 'Strong', overall_reasoning: 'ok',
});

/** A fake Gemini client; `answers` are replayed in order, each a text and a finish reason. */
function fakeClient(sent, answers = []) {
  return { models: { generateContentStream: async (req) => {
    const { abortSignal, ...config } = req.config;
    const { text = REVIEW, finishReason = 'STOP' } = answers[sent.length] ?? {};
    sent.push({ ...req, config });
    return (async function* () { yield { text, candidates: [{ finishReason }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }; })();
  } } };
}

const made = [];
let cwd;
function tempRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-input-'));
  made.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}
before(() => { cwd = process.cwd(); process.chdir(tempRepo(GOLDEN.files)); });
after(() => {
  process.chdir(cwd);
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

async function send({ transcript = GOLDEN.transcript, mode = 'code', options, model = null, provider = 'gemini' } = {}) {
  const sent = [];
  const raw = typeof transcript === 'string' ? transcript : JSON.stringify(transcript);
  const out = await runFinalReview(provider, fakeClient(sent), GOLDEN.planContent, raw, BRIEF, mode, model, options);
  return { ...sent[0], envelope: out.result._envelope };
}
const today = (extra = {}) => send(extra);
const withSwitch = (extra = {}) => send({ ...extra, options: { ...extra.options, inputProfile: COMPACT } });
const same = (a, b) => {
  assert.equal(a.contents, b.contents);
  assert.equal(a.config.systemInstruction, b.config.systemInstruction);
};
const noInventory = (s) => s.replace(/## Repository Context[\s\S]*?\n---\n/, '');

describe('without the switch file the request is today\'s', () => {
  it('there is no profile, so nothing is printed, passed on or recorded', async () => {
    assert.equal(resolveInputProfile({ repoRoot: process.cwd(), provider: 'gemini', model: 'gemini-4-neon', auditMode: 'code', transcriptContent: JSON.stringify(GOLDEN.transcript) }), null);
    const sent = await today();
    assert.equal('inputProfile' in sent.envelope, false);
  });
  it('the envelope is the one recorded from main (inventory aside), inventory included', async () => {
    const sent = await today();
    assert.match(sent.contents, /## Repository Context \(tier T\d\)\n<repo_inventory>/);
    assert.equal(noInventory(sent.contents), GOLDEN.today.contentsWithoutInventory);
  });
});

describe('compact input equals the tested input (P4)', () => {
  it('gives the tested patch\'s prompt and system prompt for the same transcript', async () => {
    const sent = await withSwitch();
    assert.equal(sent.contents, GOLDEN.expected.contents);
    assert.equal(sent.config.systemInstruction, GOLDEN.expected.systemInstruction);
    assert.equal(sent.envelope.inputProfile, 'compact');
  });
});

const threeRounds = (pad = '') => {
  const f = (id, detail, extra = {}) => ({ id, severity: 'HIGH', category: 'c', section: 'src/sum.mjs', detail: `${detail}${pad}`, recommendation: 'r', ...extra });
  return {
    ...GOLDEN.transcript,
    rounds: [
      { round: 1, findings: [f('H1', 'the dismissed one'), f('H2', 'the fixed one')] },
      { round: 2, findings: [f('H3', 'the reopened one', { is_reopened: true })] },
      { round: 3, findings: [f('H4', 'the pre-existing one', { pre_existing: true })] },
    ],
    claude_resolutions: ['R1 H1 [HIGH] dismissed/pending (overrule) — d', 'R1 H2 [HIGH] accepted/fixed (sustain) — f', 'R2 H3 [HIGH] accepted/pending (sustain) — r', 'R3 H4 [HIGH] dismissed/pending (compromise) — p'],
  };
};

describe('a plan review that is handed the compact profile keeps its own prompt', () => {
  const planTranscript = { audit_mode: 'plan', rounds: GOLDEN.transcript.rounds, code_files: [], changed_files: [], claude_resolutions: GOLDEN.transcript.claude_resolutions };
  it('drops the inventory and compacts the transcript, but not the plan prompt', async () => {
    const compact = await send({ mode: 'plan', transcript: planTranscript, options: { inputProfile: COMPACT } });
    const full = await send({ mode: 'plan', transcript: planTranscript });
    assert.match(full.contents, /## Repository Context/);
    assert.doesNotMatch(compact.contents, /## Repository Context/);
    assert.ok(compact.contents.length < full.contents.length);
    assert.equal(compact.config.systemInstruction, full.config.systemInstruction);
    assert.match(compact.config.systemInstruction, /FINAL GATE in a multi-model audit pipeline/);
    assert.equal(compact.envelope.inputProfile, 'compact');
  });
});

describe('more than one round survives (P4b)', () => {
  for (const [name, pad] of [['small', ''], ['very large', 'x'.repeat(120_000)]]) {
    it(`every finding and ruling arrives with its round (${name})`, async () => {
      const { contents } = await withSwitch({ transcript: threeRounds(pad) });
      const tx = JSON.parse(contents.split('## Audit Transcript (Claude-GPT Deliberation)\n')[1].split('\n---\n')[0]);
      assert.deepEqual(tx.rounds.map((r) => [r.round, r.findings.map((x) => x.id)]), [[1, ['H1', 'H2']], [2, ['H3']], [3, ['H4']]]);
      assert.deepEqual(tx.claude_resolutions, threeRounds().claude_resolutions);
    });
  }
  for (const envelopeScope of ['thin', 'gap']) {
    it(`a ${envelopeScope} envelope gets today's bytes`, async () => {
      same(await withSwitch({ transcript: threeRounds(), options: { envelopeScope } }), await today({ transcript: threeRounds(), options: { envelopeScope } }));
    });
  }
});

describe('outside the tested conditions the input is today\'s (P5)', () => {
  const base = () => ({ repoRoot: tempRepo({ [SWITCH_FILE]: JSON.stringify(SWITCH) }), provider: 'gemini', model: 'gemini-4-neon', auditMode: 'code', round: null, role: null, batch: false, transcriptContent: JSON.stringify(GOLDEN.transcript) });
  it('applies inside them, with round 1 or none', () => {
    for (const round of [null, 1]) assert.equal(resolveInputProfile({ ...base(), round }).profile, 'compact');
  });
  for (const [name, over] of Object.entries({
    'a plan review': { auditMode: 'plan' }, 'round 2': { round: 2 }, 'another provider': { provider: 'claude-opus' },
    'another model': { model: 'gemini-5' }, adjudicator: { role: 'adjudicator-only' }, batch: { batch: true },
    'a raw transcript': { transcriptContent: '# notes' }, 'a finding that is not an object': { transcriptContent: '{"rounds":[{"findings":[null]}]}' }, 'a transcript without rounds': { transcriptContent: '{"changed_files":[]}' },
  })) {
    it(name, () => {
      const got = resolveInputProfile({ ...base(), ...over });
      assert.equal(got.profile, 'today');
      assert.match(inputProfileLine(got), /\[final-review\] input: today — /);
    });
  }
  // The run sends today's bytes even if a caller hands the profile to a call outside those conditions.
  it('a shadow (model override) gets today\'s bytes', async () => same(await withSwitch({ model: 'gemini-4-neon' }), await today({ model: 'gemini-4-neon' })));
  it('a raw transcript gets today\'s bytes', async () => same(await withSwitch({ transcript: '# notes' }), await today({ transcript: '# notes' })));
  it('a resolved "today" profile gets today\'s bytes', async () => {
    same(await send({ options: { inputProfile: { profile: 'today', projectFacts: null, reason: 'r' } } }), await today());
  });
  it('an adjudicator run keeps its own prompt', async () => {
    const sent = [];
    await runAdjudicatorOnlyReview('gemini', fakeClient(sent), GOLDEN.planContent, JSON.stringify(GOLDEN.transcript), BRIEF, 'code');
    assert.match(sent[0].config.systemInstruction, /ADJUDICATOR-ONLY MODE/);
    assert.ok(sent[0].contents.includes(BRIEF));
  });
});

describe('a bad switch file falls back loudly (P6)', () => {
  const resolve = (repoRoot) => resolveInputProfile({ repoRoot, provider: 'gemini', model: 'gemini-4-neon', auditMode: 'code', transcriptContent: JSON.stringify(GOLDEN.transcript) });
  const warns = (got) => { assert.equal(got.profile, 'today'); assert.equal(got.projectFacts, null); assert.match(got.reason, /^WARNING: .* cannot be used/); };
  for (const [name, method] of [['open', 'openSync'], ['read', 'readFileSync']]) {
    it(`a file whose ${name} fails warns and does not throw`, () => {
      const repoRoot = tempRepo({ [SWITCH_FILE]: JSON.stringify(SWITCH) });
      const failing = { ...fs, [method]: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } };
      warns(resolveInputProfile({ repoRoot, provider: 'gemini', model: 'gemini-4-neon', auditMode: 'code', transcriptContent: '{}', fs: failing }));
    });
  }
  it('broken JSON', () => warns(resolve(tempRepo({ [SWITCH_FILE]: '{' }))));
  it('an unknown key', () => warns(resolve(tempRepo({ [SWITCH_FILE]: JSON.stringify({ ...SWITCH, extra: 1 }) }))));
  it('a link that resolves to a secret folder: the content is never read into the prompt', async () => {
    const repo = tempRepo({ '.ssh/final-review-input.json': JSON.stringify({ ...SWITCH, projectFacts: 'SECRET_MARKER' }) });
    fs.symlinkSync(path.join(repo, '.ssh'), path.join(repo, '.audit-loop'), 'junction');
    const got = resolve(repo);
    warns(got);
    const sent = await send({ options: { inputProfile: got } });
    assert.doesNotMatch(sent.contents, /SECRET_MARKER/);
    same(sent, await today());
  });
});

describe('the retry and the records keep the full transcript (P7)', () => {
  it('a truncated answer is retried with the hint, and the full transcript is what comes back', async () => {
    const sent = [];
    const transcript = { ...GOLDEN.transcript, presented_dismissals: [{ id: 'M1' }] };
    const out = await runReviewWithRetry('gemini', fakeClient(sent, [{ text: '{"verdict":', finishReason: 'MAX_TOKENS' }]), GOLDEN.planContent, JSON.stringify(transcript), BRIEF, 'code', null, { inputProfile: COMPACT });
    assert.equal(sent.length, 2);
    assert.doesNotMatch(sent[0].contents, /_retryHint/);
    assert.match(sent[1].contents, /_retryHint.*truncated/);
    assert.deepEqual(JSON.parse(out.transcriptContent).presented_dismissals, [{ id: 'M1' }]);
    assert.ok(JSON.parse(out.transcriptContent).rounds[0].findings[0].recommendation);
  });
  it('the coverage note is built from the full transcript', async () => {
    const covered = { ...GOLDEN.transcript, rounds: [{ ...GOLDEN.transcript.rounds[0], _coverage: { status: 'incomplete', gate: 'fail', counts: { required: 1, examined: 0 }, changedTotal: 1, files: [] } }] };
    const note = (s) => s.slice(s.indexOf('## Audit Coverage'), s.indexOf('## Audit Transcript'));
    const [a, b] = [await withSwitch({ transcript: covered }), await today({ transcript: covered })];
    assert.match(a.contents, /Coverage status: \*\*incomplete\*\*/);
    assert.equal(note(a.contents), note(b.contents));
  });
});

describe('the synced copy behaves like the source (P8)', () => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  let bundle;
  before(() => {
    // Inside the repo so that the copy resolves node_modules exactly as this checkout does.
    fs.mkdirSync(path.join(repoRoot, '.audit'), { recursive: true });
    bundle = fs.mkdtempSync(path.join(repoRoot, '.audit', 'p8-bundle-'));
    made.push(bundle);
    // Committed files only: the closure also lists generated ones (the sync manifest) that a clean checkout lacks.
    const committed = new Set(execFileSync('git', ['ls-files', '-z', 'scripts'], { cwd: repoRoot, encoding: 'utf-8' }).split('\0'));
    for (const rel of getSyncClosure().files.filter((f) => committed.has(f))) {
      const dest = path.join(bundle, sourceRelToDestRel(rel));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, rel), dest);
    }
  });
  const inBundle = (rel) => pathToFileURL(path.join(bundle, sourceRelToDestRel(rel))).href;

  it('both new modules arrive through the import closure', () => {
    for (const rel of ['scripts/lib/final-review/input-profile.mjs', 'scripts/lib/final-review/repo-context-block.mjs']) {
      assert.ok(fs.existsSync(path.join(bundle, sourceRelToDestRel(rel))), rel);
    }
  });
  it('with no switch file the assembled input matches the source\'s', async () => {
    const synced = await import(inBundle('scripts/gemini-review.mjs'));
    const sent = [];
    await synced.runFinalReview('gemini', fakeClient(sent), GOLDEN.planContent, JSON.stringify(GOLDEN.transcript), BRIEF, 'code', null, {});
    same(sent[0], await today());
    const profile = await import(inBundle('scripts/lib/final-review/input-profile.mjs'));
    assert.equal(profile.resolveInputProfile({ repoRoot: process.cwd(), provider: 'gemini', model: 'gemini-4-neon', auditMode: 'code', transcriptContent: '{}' }), null);
  });
  it('with no slim declaration the checker gives the source\'s findings', () => {
    const consumer = tempRepo({ 'AGENTS.md': '# A\n', 'CLAUDE.md': '# C\n\n@./AGENTS.md\n', 'docs/x.md': 'x\n' });
    const check = (script) => {
      const run = spawnSync(process.execPath, [script, '--repo', consumer, '--format', 'json'], { encoding: 'utf-8' });
      return { status: run.status, out: JSON.parse(run.stdout) };
    };
    const rel = 'scripts/check-context-drift.mjs';
    const [copy, source] = [check(path.join(bundle, sourceRelToDestRel(rel))), check(path.join(repoRoot, rel))];
    assert.deepEqual(copy, source);
  });
});
