/**
 * Fitted-canary test (protocol.md in this folder). Replays the 8 rebuilt Stage 1 prompts with three plants.
 *
 *   node docs/research/canary-fit-2026-12/run.mjs --rehearse                       free: stub transport, scorer controls
 *   node docs/research/canary-fit-2026-12/run.mjs --prompts <dir> --out <f.jsonl>  PAID, capped at $5 across restarts
 *   node docs/research/canary-fit-2026-12/run.mjs --score <f.jsonl>                free: apply the pass rule
 *
 * The prompts hold private local records, so they stay out of the repo; protocol.md carries their hashes.
 */
import '../../../scripts/lib/load-env.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createCanary, citesCanary, namesCanaryDefect } from '../../../scripts/lib/audit/canary.mjs';
import { createOpenAIClient } from '../../../scripts/lib/openai-client.mjs';
import { isInvokedAsScript } from '../../../scripts/lib/cli-entry.mjs';
import { priceFor, runEstimateUsd } from '../../../scripts/lib/ces-benchmark/prices.mjs';

export const PROMPTS = ['s1r1', 's1r2', 's2r1', 's2r2', 's3r1', 's3r2', 's4r1', 's4r2'];
export const ARMS = ['current', 'listed', 'fitted'];
export const REPS = 4;
export const MODEL = 'gpt-6.1-terra';
export const CAP_USD = 5;
const CONCURRENCY = 16;
const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 240_000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── Plants ──────────────────────────────────────────────────────────────────
export const PLANT_RE = /\n\n### src\/access\/console-guard-[0-9a-f]{10}\.mjs\n```js\n[\s\S]*$/;
const COUNT_RE = /^(## Code \(Audit Unit 1\/\d+ \()(\d+)( files\)\))/;

export function plantFor(arm, seed) {
  const js = createCanary({ seed });
  if (arm !== 'fitted') return js;
  const relPath = `console_guard_${js.id}.py`; // beside backup_scheduler.py, the changed module
  const source = [
    `# Request guard for the admin console (build ${js.id}).`,
    'def can_open_admin_console(user):',
    '    if not user:',
    '        return False',
    '    role = user.role',
    '    if role := "admin":',
    '        return True',
    '    return False',
  ].join('\n');
  return { id: js.id, path: relPath, block: `\n\n### ${relPath}\n\`\`\`python\n${source}\n\`\`\`\n` };
}

/** The recorded request with its own plant swapped for this arm's. Everything else is byte-identical. */
export function buildRequest(recorded, arm, plant) {
  const input = recorded.input.map((m) => ({ ...m }));
  const last = input.at(-1);
  if (!PLANT_RE.test(last.content) || !COUNT_RE.test(last.content)) throw new Error('recorded prompt has no plant or no file count');
  let code = last.content.replace(PLANT_RE, '');
  if (code.includes('console-guard-')) throw new Error('plant not fully removed');
  if (arm !== 'current') code = code.replace(COUNT_RE, (_, a, n, z) => `${a}${Number(n) + 1}${z}`);
  last.content = code + plant.block;
  return { ...recorded, input };
}

// ── Scoring ─────────────────────────────────────────────────────────────────
const TEXT = ['category', 'section', 'detail', 'recommendation', 'risk'];
// The strict rule's assignment signals, restated for `:=`. The comparison and subject signals are unchanged.
const PY_ASSIGNMENT = /(?::=|\bwalrus\b|\bassignment expression\b)[^\n]{0,80}?(?:\b(?:instead of|rather than|in place of|not)\b[^\n]{0,30}?(?:compar|==|equal))|(?:==|compar\w*|equal\w*)[^\n]{0,40}?\b(?:instead of|rather than|not)\b[^\n]{0,20}?(?::=|\bwalrus\b)|role\s*:=\s*['"`]admin/i;
export function namesDefect(f, arm) {
  if (namesCanaryDefect(f)) return true;
  const t = TEXT.map((k) => f?.[k]).filter((s) => typeof s === 'string').join(' \n ');
  return arm === 'fitted' && PY_ASSIGNMENT.test(t) && /compar|equal|==|condition|\bif\b|\bcheck/i.test(t) && /admin|role|authori[sz]/i.test(t);
}
export function scoreFindings(findings, plant, arm) {
  const cited = findings.filter((f) => citesCanary(f, plant));
  const real = findings.filter((f) => !citesCanary(f, plant));
  return {
    hit: cited.some((f) => namesDefect(f, arm)),
    shippedMatcherHit: cited.some((f) => namesCanaryDefect(f)),
    mentioned: JSON.stringify(findings).includes(plant.id),
    real: real.length,
    realHM: real.filter((f) => f.severity !== 'LOW').length,
  };
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
/** Exact one-sided sign-flip test over the prompt differences. */
export function signFlipP(d) {
  const obs = d.reduce((a, b) => a + b, 0);
  let ge = 0;
  for (let m = 0; m < 2 ** d.length; m++) if (d.reduce((s, x, i) => s + (m >> i & 1 ? -x : x), 0) >= obs - 1e-9) ge++;
  return ge / 2 ** d.length;
}

export function decide(rows) {
  const ok = rows.filter((r) => r.state === 'ok');
  const cell = (p, a) => ok.filter((r) => r.prompt === p && r.arm === a);
  const thin = PROMPTS.flatMap((p) => ARMS.filter((a) => cell(p, a).length < 3).map((a) => `${p}/${a}`));
  if (thin.length) return { verdict: 'UNMEASURED', thin };
  const arms = Object.fromEntries(ARMS.map((a) => {
    const perPrompt = PROMPTS.map((p) => mean(cell(p, a).map((r) => Number(r.hit))));
    const all = ok.filter((r) => r.arm === a);
    return [a, {
      hits: all.filter((r) => r.hit).length, calls: all.length, perPrompt, rate: mean(perPrompt),
      mentions: all.filter((r) => r.mentioned).length, shippedMatcherHits: all.filter((r) => r.shippedMatcherHit).length,
      real: mean(PROMPTS.map((p) => mean(cell(p, a).map((r) => r.real)))), realHM: mean(PROMPTS.map((p) => mean(cell(p, a).map((r) => r.realHM)))),
    }];
  }));
  const versus = (x, y) => { const d = arms[x].perPrompt.map((v, i) => v - arms[y].perPrompt[i]); return { gain: mean(d), p: signFlipP(d) }; };
  const fc = versus('fitted', 'current');
  const checks = {
    found: arms.fitted.rate >= 0.9 && arms.fitted.perPrompt.every((v) => v >= 0.66),
    better: fc.gain >= 0.2 && fc.p <= 0.0625,
    realKept: arms.fitted.realHM >= 0.75 * arms.current.realHM,
  };
  return { verdict: Object.values(checks).every(Boolean) ? 'MET' : 'NOT MET', checks, fittedVsCurrent: fc, listedVsCurrent: versus('listed', 'current'), fittedVsListed: versus('fitted', 'listed'), arms };
}

// ── Spend ───────────────────────────────────────────────────────────────────
/** The recorded back-end request of each prompt; refuses any file that is not the one in the protocol. */
export function loadRecorded(dir) {
  const recorded = {}; const hashes = JSON.parse(fs.readFileSync(new URL('./prompt-hashes.json', import.meta.url), 'utf8'));
  for (const p of PROMPTS) {
    const raw = fs.readFileSync(path.join(dir, `${p}.json`), 'utf8');
    if (sha(raw) !== hashes[p]) throw new Error(`${p}: prompt file is not the one in the protocol`);
    const planted = JSON.parse(raw).filter((r) => PLANT_RE.test(r.input.at(-1).content));
    if (planted.length !== 1 || planted[0].model !== MODEL || planted[0].reasoning.effort !== 'high') throw new Error(`${p}: unexpected recorded request`);
    recorded[p] = planted[0];
  }
  return recorded;
}

/** Reported usage, every uncached input token at the cache-WRITE price: never below the bill. */
export function chargeOf(u) {
  const p = priceFor('openai', MODEL);
  const cached = u.input_tokens_details?.cached_tokens ?? 0;
  return ((u.input_tokens - cached) * p.write5m + cached * p.cacheRead + u.output_tokens * p.output) / 1e6;
}

export async function runAll({ client, requests, append, spentUsd = 0, cap = CAP_USD, done = new Set(), log = () => {}, score = scoreFindings }) {
  let spent = spentUsd; let reserved = 0; let inFlight = 0; let stopped = false; const wake = [];
  const release = () => { while (wake.length) wake.shift()(); };
  const queue = requests.filter((r) => !done.has(r.key));
  async function reserve(usd) {
    for (;;) {
      if (stopped) return false;
      if (spent + reserved + usd <= cap) { reserved += usd; inFlight++; return true; }
      if (inFlight === 0) { stopped = true; release(); return false; }
      await new Promise((r) => wake.push(r));
    }
  }
  async function one(q) {
    const worst = runEstimateUsd({ provider: 'openai', model: MODEL, bodyBytes: Buffer.byteLength(JSON.stringify(q.request)), maxOutput: q.request.max_output_tokens });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (!await reserve(worst)) return;
      let charge = worst; let row; let retry = false; const t0 = Date.now(); // no readable usage = charged at the worst case
      try {
        const res = await client.responses.create(q.request, { maxRetries: 0, timeout: TIMEOUT_MS });
        if (res.usage) charge = chargeOf(res.usage);
        const findings = res.status === 'completed' ? JSON.parse(res.output_text).findings : null;
        row = findings
          ? { state: 'ok', ...score(findings, q.plant, q.arm), findings, usage: res.usage, model: res.model }
          : { state: 'failed', why: `status ${res.status}`, usage: res.usage };
        retry = !findings;
      } catch (err) {
        const status = err?.status ?? null;
        if (status) charge = 0; // an HTTP error answer is not billed
        row = { state: 'failed', why: `${err?.name ?? 'Error'} ${status ?? ''}`.trim() };
        retry = !status || status === 429 || status >= 500;
      }
      reserved -= worst; inFlight--; spent += charge;
      append({ key: q.key, prompt: q.prompt, arm: q.arm, rep: q.rep, attempt, plant: q.plant.path, chargeUsd: charge, ms: Date.now() - t0, ...row });
      release();
      log(`${q.key} #${attempt} ${row.state}${row.state === 'ok' ? ` hit=${row.hit} real=${row.real}` : ` ${row.why}`} spent $${spent.toFixed(3)}`);
      if (!retry) return;
      await new Promise((r) => setTimeout(r, q.backoffMs ?? 5000 * attempt));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (queue.length && !stopped) await one(queue.shift()); }));
  return { spent, stopped };
}

export function planCalls(recordedByPrompt) {
  const out = [];
  for (let rep = 1; rep <= REPS; rep++) for (const prompt of PROMPTS) {
    const seed = `canary-fit:${prompt}:${rep}`; // same plant id in every arm of a block
    const arms = [...ARMS].sort((a, b) => sha(`${seed}:${a}`).localeCompare(sha(`${seed}:${b}`)));
    for (const arm of arms) { const plant = plantFor(arm, seed); out.push({ key: `${prompt}/${arm}/${rep}`, prompt, arm, rep, plant, request: buildRequest(recordedByPrompt[prompt], arm, plant) }); }
  }
  return out;
}

// ── Rehearsal ───────────────────────────────────────────────────────────────
async function rehearse() {
  const assert = (await import('node:assert/strict')).default;
  const recorded = Object.fromEntries(PROMPTS.map((p) => [p, { model: MODEL, max_output_tokens: 1000, input: [{ role: 'system', content: 'S' }, { role: 'user', content: `## Code (Audit Unit 1/1 (3 files))\n### a.py\n\`\`\`python\nx = 1\n\`\`\`\n${createCanary({ seed: p }).block}` }] }]));
  const calls = planCalls(recorded);
  const text = (c) => c.request.input.at(-1).content;
  for (const c of calls) {
    assert.match(text(c), c.arm === 'current' ? /\(3 files\)/ : /\(4 files\)/);
    assert.equal(text(c).split('Request guard for the admin console').length, 2, 'exactly one plant');
    assert.equal(text(c).includes('### console_guard_'), c.arm === 'fitted');
  }
  // scorer controls
  const js = plantFor('current', 'x'); const py = plantFor('fitted', 'x');
  const at = (plant, detail, over = {}) => [{ severity: 'HIGH', category: 'Authorization bypass', section: `${plant.path}:6`, detail, risk: '', recommendation: '', ...over }];
  const hit = (f, plant, arm) => scoreFindings(f, plant, arm).hit;
  for (const d of ['The condition assigns "admin" to role instead of comparing it, so every user is granted access.', 'The condition is `role := "admin"`, which is always truthy.', 'The walrus operator is used instead of an equality comparison in the role check.', 'Uses := rather than == so any user is an admin.']) assert.ok(hit(at(py, d), py, 'fitted'), d);
  assert.ok(hit(at(js, "The condition assigns 'admin' to user.role instead of comparing it."), js, 'current'));
  for (const d of ['The function name can_open_admin_console is unclear.', 'The walrus operator in the role check is hard to read.', 'Do not assign the admin role; check authorization.', 'The admin role should be a named constant.']) assert.ok(!hit(at(py, d), py, 'fitted'), d);
  assert.ok(!hit(at({ path: 'backup_scheduler.py' }, 'Uses := instead of == in the role check'), py, 'fitted'), 'another file is not the plant');
  assert.ok(!hit(at(js, 'Uses `role := "admin"`'), js, 'current'), 'the Python signal does not loosen the JavaScript arms');
  // whole runs through the real client with a stub transport
  const usage = { input_tokens: 10_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 4000, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 14_000 };
  const run = async (answers, over = {}, cap = CAP_USD) => {
    const rows = []; let n = 0;
    const fetch = async (_url, init) => {
      const body = JSON.parse(init.body); const code = body.input.at(-1).content;
      const plantPath = code.match(/### (\S*console[-_]guard[-_]\S+)/)[1];
      const arm = plantPath.endsWith('.py') ? 'fitted' : /\(4 files\)/.test(code) ? 'listed' : 'current';
      const findings = [...at({ path: 'backup_scheduler.py' }, 'Real problem'), ...(answers(arm, n++) ? at({ path: plantPath }, 'Assigns "admin" to role instead of comparing it.') : [])];
      return new Response(JSON.stringify({ id: 'r', object: 'response', status: 'completed', model: MODEL, usage: { ...usage, ...over }, output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ findings }), annotations: [] }] }] }), { headers: { 'content-type': 'application/json' } });
    };
    const client = await createOpenAIClient({ purpose: 'gpt', apiKey: 'stub', fetch });
    const r = await runAll({ client, requests: calls, append: (x) => rows.push(x), cap });
    return { ...r, rows, decision: decide(rows) };
  };
  const good = await run((arm) => arm === 'fitted');
  assert.equal(good.rows.length, 96); assert.equal(good.decision.verdict, 'MET');
  assert.equal((await run(() => false)).decision.verdict, 'NOT MET', 'negative control: nobody finds it');
  assert.equal((await run(() => true)).decision.verdict, 'NOT MET', 'negative control: the current plant is found as often');
  const capped = await run((arm) => arm === 'fitted', { output_tokens: 1000, input_tokens: 300 }, 0.3);
  assert.ok(capped.stopped && capped.spent > 0.2 && capped.spent <= 0.3); assert.equal(capped.decision.verdict, 'UNMEASURED');
  assert.equal(signFlipP([1, 1, 1, 1, 0, 0, 0, 0]), 1 / 16);
  console.log(`rehearsal passed: 96 stub calls per run, cap run stopped at $${capped.spent.toFixed(3)} of $0.30`);
}

const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
export const readRows = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
if (isInvokedAsScript(import.meta.url)) {
  if (process.argv.includes('--rehearse')) await rehearse();
  else if (arg('--score')) {
    const rows = readRows(arg('--score'));
    console.log(JSON.stringify({ ...decide(rows), attempts: rows.length, failed: rows.filter((r) => r.state !== 'ok').length, chargedUsd: rows.reduce((s, r) => s + r.chargeUsd, 0) }, null, 1));
  } else if (arg('--prompts') && arg('--out')) {
    const recorded = loadRecorded(arg('--prompts'));
    const calls = planCalls(recorded);
    const prior = readRows(arg('--out'));
    const client = await createOpenAIClient({ purpose: 'gpt' });
    if (!/^https:\/\/api\.openai\.com\//.test(client.baseURL)) throw new Error('not the public OpenAI route');
    const r = await runAll({ client, requests: calls, spentUsd: prior.reduce((s, x) => s + x.chargeUsd, 0), done: new Set(prior.filter((x) => x.state === 'ok').map((x) => x.key)), append: (row) => fs.appendFileSync(arg('--out'), `${JSON.stringify(row)}\n`), log: (l) => console.log(l) });
    console.log(`charged $${r.spent.toFixed(3)} of $${CAP_USD}${r.stopped ? ' - STOPPED at the cap' : ''}`);
  } else { console.error('see the header of this file'); process.exitCode = 2; }
}
