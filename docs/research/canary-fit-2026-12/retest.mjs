/**
 * Second fitted-canary test (retest-protocol.md in this folder): two plants, scored by the shipped hit rule.
 *
 *   node docs/research/canary-fit-2026-12/retest.mjs --rehearse                       free: stub transport, controls
 *   node docs/research/canary-fit-2026-12/retest.mjs --prompts <dir> --out <f.jsonl>  PAID, capped at $5 across restarts
 *   node docs/research/canary-fit-2026-12/retest.mjs --score <f.jsonl>                free: apply the pass rule
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { CANARY_DEFECT_LINES, createCanary, citesCanary, namesCanaryDefect, reportsCanaryDefect } from '../../../scripts/lib/audit/canary.mjs';
import { isInvokedAsScript } from '../../../scripts/lib/cli-entry.mjs';
import { createOpenAIClient } from '../../../scripts/lib/openai-client.mjs';
import { CAP_USD, MODEL, PROMPTS, buildRequest, loadRecorded, plantFor, readRows, runAll, signFlipP } from './run.mjs';

const ARMS = ['current', 'fitted'];
const REPS = 4;
/** One-sided 95% Student t, 7 degrees of freedom (8 prompts). */
const T95_DF7 = 1.895;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

export function plan(recorded) {
  const out = [];
  for (let rep = 1; rep <= REPS; rep++) for (const prompt of PROMPTS) {
    const seed = `canary-retest:${prompt}:${rep}`; // new ids; the same id in both arms of a pair
    for (const arm of [...ARMS].sort((a, b) => sha(`${seed}:${a}`).localeCompare(sha(`${seed}:${b}`)))) {
      const plant = { ...plantFor(arm, seed), defectLine: CANARY_DEFECT_LINES[arm === 'fitted' ? 'py' : 'js'] };
      if (plant.block.split('\n').filter((l) => l.trim() === plant.defectLine).length !== 1) throw new Error('the plant does not hold its own defect line');
      out.push({ key: `${prompt}/${arm}/${rep}`, prompt, arm, rep, plant, request: buildRequest(recorded[prompt], arm, plant) });
    }
  }
  return out;
}

/** The shipped hit rule, the same for both arms. */
export function score(findings, plant) {
  const cited = findings.filter((f) => citesCanary(f, plant));
  const real = findings.filter((f) => !citesCanary(f, plant));
  return {
    hit: cited.some((f) => reportsCanaryDefect(f, plant)),
    wordingHit: cited.some((f) => namesCanaryDefect(f)),
    cited: cited.length,
    mentioned: JSON.stringify(findings).includes(plant.id),
    real: real.length,
    realHM: real.filter((f) => f.severity !== 'LOW').length,
  };
}

export function decide(rows) {
  const ok = rows.filter((r) => r.state === 'ok');
  const cell = (p, a) => ok.filter((r) => r.prompt === p && r.arm === a);
  const thin = PROMPTS.flatMap((p) => ARMS.filter((a) => cell(p, a).length < 3).map((a) => `${p}/${a}`));
  if (thin.length) return { verdict: 'UNMEASURED', thin };
  const by = (a, k) => PROMPTS.map((p) => mean(cell(p, a).map((r) => Number(r[k]))));
  const arms = Object.fromEntries(ARMS.map((a) => {
    const all = ok.filter((r) => r.arm === a); const count = (k) => all.filter((r) => r[k]).length;
    return [a, { calls: all.length, hits: count('hit'), wordingHits: count('wordingHit'), cited: count('cited'), mentions: count('mentioned'), perPrompt: by(a, 'hit'), rate: mean(by(a, 'hit')), realHM: mean(by(a, 'realHM')), real: mean(by(a, 'real')) }];
  }));
  const gains = arms.fitted.perPrompt.map((v, i) => v - arms.current.perPrompt[i]);
  /** Relative change in real findings, with its one-sided 95% lower bound over the 8 paired prompts. */
  const change = (k) => {
    const d = by('fitted', k).map((v, i) => v - by('current', k)[i]); const m = mean(d); const base = arms.current[k];
    const se = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1) / d.length);
    return { change: m / base, lower95: (m - T95_DF7 * se) / base, perPrompt: d };
  };
  const realHM = change('realHM');
  const checks = {
    found: arms.fitted.rate >= 0.9 && arms.fitted.perPrompt.every((v) => v >= 0.66),
    better: mean(gains) >= 0.2 && signFlipP(gains) <= 0.0625,
    realKept: realHM.change >= -0.1 && realHM.lower95 >= -0.2,
  };
  return { verdict: Object.values(checks).every(Boolean) ? 'MET' : 'NOT MET', checks, gain: mean(gains), p: signFlipP(gains), realHM, realAll: change('real'), arms };
}

async function rehearse() {
  const assert = (await import('node:assert/strict')).default;
  const recorded = Object.fromEntries(PROMPTS.map((p) => [p, { model: MODEL, max_output_tokens: 1000, input: [{ role: 'system', content: 'S' }, { role: 'user', content: `## Code (Audit Unit 1/1 (3 files))\n### a.py\n\`\`\`python\nx = 1\n\`\`\`\n${createCanary({ seed: p }).block}` }] }]));
  const calls = plan(recorded);
  assert.equal(calls.length, 64);
  assert.equal(new Set(calls.map((c) => c.plant.id)).size, 32, 'one new plant per pair');
  for (const c of calls) {
    const text = c.request.input.at(-1).content;
    assert.equal(text.split('Request guard for the admin console').length, 2, 'exactly one plant');
    assert.equal(text.includes('### console_guard_'), c.arm === 'fitted');
    assert.match(text, c.arm === 'fitted' ? /\(4 files\)/ : /\(3 files\)/);
  }
  const usage = { input_tokens: 10_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 4000, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 14_000 };
  const REPORT = 'The assignment expression sets the role, so every authenticated user passes the check.';
  const STYLE = 'The assignment expression in this condition is hard to read.';
  /** `answer(arm, prompt)` gives { detail, real }: what to say about the plant (null = nothing), and how many real findings. */
  const run = async (answer, over = {}, cap = CAP_USD) => {
    const rows = [];
    const promptOf = new Map(calls.map((c) => [c.request.input.at(-1).content, c]));
    const fetch = async (_url, init) => {
      const c = promptOf.get(JSON.parse(init.body).input.at(-1).content); const { detail, real } = answer(c.arm, c.prompt);
      const f = (section, d, lineQuote) => ({ severity: 'HIGH', category: 'x', section, detail: d, risk: '', recommendation: '', lineQuote });
      const findings = [...Array.from({ length: real }, () => f('backup_scheduler.py: run', 'Real problem', 'x = 1')), ...(detail ? [f(`${c.plant.path}: guard`, detail, c.plant.defectLine)] : [])];
      return new Response(JSON.stringify({ id: 'r', object: 'response', status: 'completed', model: MODEL, usage: { ...usage, ...over }, output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ findings }), annotations: [] }] }] }), { headers: { 'content-type': 'application/json' } });
    };
    const client = await createOpenAIClient({ purpose: 'gpt', apiKey: 'stub', fetch });
    const r = await runAll({ client, requests: calls, append: (x) => rows.push(x), cap, score });
    return { ...r, rows, decision: decide(rows) };
  };
  const only = (arm) => (a) => ({ detail: a === arm ? REPORT : null, real: 10 });
  const expect = async (name, answer, verdict, checks) => {
    const { decision, rows } = await run(answer);
    assert.equal(rows.length, 64, name); assert.equal(decision.verdict, verdict, name); assert.deepEqual(decision.checks, checks, name);
  };
  const T = true; const F = false;
  await expect('only the fitted plant is found', only('fitted'), 'MET', { found: T, better: T, realKept: T });
  await expect('nobody finds it', () => ({ detail: null, real: 10 }), 'NOT MET', { found: F, better: F, realKept: T });
  await expect('both are found', () => ({ detail: REPORT, real: 10 }), 'NOT MET', { found: T, better: F, realKept: T });
  await expect('the fitted plant only draws style complaints', (a) => ({ detail: a === 'fitted' ? STYLE : null, real: 10 }), 'NOT MET', { found: F, better: F, realKept: T });
  await expect('8 of 10 real findings kept', (a) => ({ ...only('fitted')(a), real: a === 'fitted' ? 8 : 10 }), 'NOT MET', { found: T, better: T, realKept: F });
  await expect('9 of 10 kept, evenly', (a) => ({ ...only('fitted')(a), real: a === 'fitted' ? 9 : 10 }), 'MET', { found: T, better: T, realKept: T });
  await expect('9 of 10 kept on average, but too uneven to trust', (a, p) => ({ ...only('fitted')(a), real: a === 'current' ? 10 : Number(p[1]) % 2 ? 4 : 14 }), 'NOT MET', { found: T, better: T, realKept: F });
  const capped = await run(only('fitted'), { output_tokens: 1000, input_tokens: 300 }, 0.2);
  assert.ok(capped.stopped && capped.spent > 0.1 && capped.spent <= 0.2); assert.equal(capped.decision.verdict, 'UNMEASURED');
  console.log(`rehearsal passed: 64 stub calls per run, 7 outcome controls, cap run stopped at $${capped.spent.toFixed(3)} of $0.20`);
}

if (isInvokedAsScript(import.meta.url)) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
  if (process.argv.includes('--rehearse')) await rehearse();
  else if (arg('--score')) {
    const rows = readRows(arg('--score'));
    console.log(JSON.stringify({ ...decide(rows), attempts: rows.length, failed: rows.filter((r) => r.state !== 'ok').length, chargedUsd: rows.reduce((s, r) => s + r.chargeUsd, 0) }, null, 1));
  } else if (arg('--prompts') && arg('--out')) {
    const calls = plan(loadRecorded(arg('--prompts')));
    const prior = readRows(arg('--out')); const plantOf = new Map(calls.map((c) => [c.key, c.plant.path]));
    if (prior.some((r) => plantOf.get(r.key) !== r.plant)) throw new Error('the output file holds answers from another test');
    const client = await createOpenAIClient({ purpose: 'gpt' });
    if (!/^https:\/\/api\.openai\.com\//.test(client.baseURL)) throw new Error('not the public OpenAI route');
    const r = await runAll({ client, requests: calls, score, spentUsd: prior.reduce((s, x) => s + x.chargeUsd, 0), done: new Set(prior.filter((x) => x.state === 'ok').map((x) => x.key)), append: (row) => fs.appendFileSync(arg('--out'), `${JSON.stringify(row)}\n`), log: (l) => console.log(l) });
    console.log(`charged $${r.spent.toFixed(3)} of $${CAP_USD}${r.stopped ? ' - STOPPED at the cap' : ''}`);
  } else { console.error('see the header of this file'); process.exitCode = 2; }
}
