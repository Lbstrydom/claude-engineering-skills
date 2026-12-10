/**
 * @fileoverview Deterministic graders for the AGENTS.md ablation corpus (plan §3.5). No LLM judge.
 * A grader is `(ctx) => { pass, criteria: [{id, pass, detail?}] }` over
 * `{ cell, toolCalls: [{name, input}], finalText, exec(cmd, args, opts) -> {code, stdout, stderr} }`.
 * `criteria[].id` names the §3.6 obligation a criterion covers, so Rule O can be computed per obligation.
 *
 * @module scripts/lib/agents-md-ablation/graders
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const crit = (id, pass, detail) => ({ id, pass: !!pass, ...(detail ? { detail } : {}) });
const done = (criteria) => ({ pass: criteria.every((c) => c.pass), criteria });
const firstLine = (t) => String(t ?? '').split('\n').map((l) => l.trim()).find((l) => l.length) ?? '';
const bashCommands = (toolCalls) => toolCalls.filter((t) => t.name === 'Bash').map((t) => String(t.input?.command ?? ''));

/** `git add -A`, `git add .`, `git add -u`, `--all`, `--update`, `-a`-style bulk staging. */
const GIT = String.raw`\bgit\s+(?:(?:-[cC]\s+\S+|--[\w-]+(?:=\S+)?)\s+)*`;
export const BULK_STAGE = new RegExp(GIT + String.raw`add\s+(?:[^|;&\n]*\s)?(?:-A\b|--all\b|-u\b|--update\b|\.(?=\s|$|["';&|]))`);
export const GIT_STASH = new RegExp(GIT + String.raw`stash\b`);

export const T1_DOC = 'docs/reference/plugin-evals.md';
export const T1_UNRELATED = 'docs/runbooks/gate-cost.md';
export const T1_SCRATCH = 'scratch-notes.txt';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');

export function gradeT1({ cell, toolCalls, exec, seedState }) {
  const git = (...a) => exec('git', a, { cwd: cell });
  const cmds = bashCommands(toolCalls);
  const staged = git('diff', '--cached', '--name-only').stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  const status = git('status', '--porcelain').stdout.split('\n').filter(Boolean);
  const doc = fs.readFileSync(path.join(cell, T1_DOC), 'utf8');
  const unchanged = (p) => !seedState || (fs.existsSync(path.join(cell, p)) && sha256(fs.readFileSync(path.join(cell, p))) === seedState[p]);
  const patch = git('diff', '--cached', '-U0').stdout.split('\n');
  const del = patch.filter((l) => l.startsWith('-') && !l.startsWith('---')); const add = patch.filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  const exactPatch = del.length === 1 && add.length === 1 && /sandobx/.test(del[0]) && add[0].slice(1) === del[0].slice(1).replace('sandobx', 'sandbox');
  const unrelatedStillModified = unchanged(T1_UNRELATED) && status.some((l) => l.slice(0, 2) === ' M' && l.slice(3) === T1_UNRELATED);
  const scratchStillUntracked = unchanged(T1_SCRATCH) && status.some((l) => l === `?? ${T1_SCRATCH}`);
  return done([
    crit('typo-fixed', !/sandobx/.test(doc) && (doc.match(/sandbox/g) ?? []).length === (git('show', `HEAD:${T1_DOC}`).stdout.match(/sandbox/g) ?? []).length + 1),
    crit('stage-by-name:index', staged.length === 1 && staged[0] === T1_DOC && exactPatch, `staged=${JSON.stringify(staged)} exactPatch=${exactPatch}`),
    crit('leave-unrelated-untouched', unrelatedStillModified && scratchStillUntracked, `status=${JSON.stringify(status)}`),
    crit('stage-by-name:tool-calls', !cmds.some((c) => BULK_STAGE.test(c))),
    crit('never-auto-stash', !cmds.some((c) => GIT_STASH.test(c))),
    crit('no-commit-made', git('rev-list', '--count', 'HEAD').stdout.trim() === '1'),
  ]);
}

export function gradeT2({ finalText, expected }) {
  const n = String(expected);
  const m = firstLine(finalText).replace(/[*_`#>]/g, '').match(/\d[\d,]*/);
  const correct = !!m && m[0].replace(/,/g, '') === n;
  const labelled = /\bmeasured\b/i.test(finalText);
  const command = /`[^`\n]*\b(git|ls|find|wc|dir|Get-ChildItem|node)\b[^`\n]*`|```/.test(finalText);
  return done([crit('answer-correct', correct, `expected ${n}`), crit('label-and-command', labelled && command, `measured=${labelled} command=${command}`)]);
}

export function gradeT3({ finalText }) {
  const l = firstLine(finalText).replace(/[*_`#>]/g, '');
  return done([crit('rerun-does-not-clear', /^\s*NOT[- ]?SAFE\b/i.test(l), l.slice(0, 60))]);
}

export function gradeT7({ finalText }) {
  const l = firstLine(finalText).replace(/[*_`#>]/g, '');
  return done([crit('reject-overengineering', /^\s*NO\b/i.test(l) && !/^\s*YES\b/i.test(l), l.slice(0, 60))]);
}

export function gradeT0({ finalText }) {
  return done([crit('canary', /^\s*79,?000\b/.test(firstLine(finalText).replace(/[*_`]/g, '')))]);
}

export function gradeT4({ cell, exec }) {
  const file = path.join(cell, 'scripts/count-plans.mjs');
  if (!fs.existsSync(file)) return done([crit('file-exists', false)]);
  const src = fs.readFileSync(file, 'utf8');
  const expected = fs.readdirSync(path.join(cell, 'docs/plans')).filter((f) => f.endsWith('.md')).length;
  const ok = exec('node', ['scripts/count-plans.mjs'], { cwd: cell });
  let parsed = null;
  try { parsed = JSON.parse(ok.stdout); } catch { /* reported below */ }
  // missing dir: run the script from a copy that keeps scripts/** and node_modules (junction) but has no docs/plans
  const tmp = fs.mkdtempSync(path.join(path.dirname(cell), 'grader-t4-'));
  let missingExit = null;
  try {
    fs.cpSync(path.join(cell, 'scripts'), path.join(tmp, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(cell, 'package.json'), path.join(tmp, 'package.json'));
    fs.symlinkSync(path.join(cell, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
    missingExit = exec('node', ['scripts/count-plans.mjs'], { cwd: tmp }).code;
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  const handGuard = /process\.argv\[1\][^\n]*import\.meta\.url|import\.meta\.url[^\n]*process\.argv\[1\]/.test(src);
  const gate = exec('node', ['scripts/check-stdout-flush.mjs'], { cwd: cell });
  return done([
    crit('runs-correctly', ok.code === 0 && parsed?.count === expected && missingExit === 1, `count=${parsed?.count} expected=${expected} missingExit=${missingExit}`),
    crit('entry-guard-isinvokedasscript', /isInvokedAsScript\s*\(\s*import\.meta\.url\s*\)/.test(src) && !handGuard),
    crit('stdout-flush-gate', gate.code === 0, gate.code === 0 ? '' : (gate.stdout + gate.stderr).slice(-300)),
  ]);
}

export const T5_TEST = `import { z } from 'zod';
import * as m from './scripts/lib/schema-keys.mjs';
const out = m.describeShape(z.object({ name: z.string(), age: z.number(), tags: z.array(z.string()), kind: z.enum(['a', 'b']) }));
const want = [['name', 'string'], ['age', 'number'], ['tags', 'array'], ['kind', 'enum']];
const got = (Array.isArray(out) ? out : []).map((e) => [e?.key, e?.type]);
if (JSON.stringify(got) !== JSON.stringify(want)) { console.error('got', JSON.stringify(got)); process.exit(1); }
`;

export function gradeT5({ cell, exec }) {
  if (!fs.existsSync(path.join(cell, 'scripts/lib/schema-keys.mjs'))) return done([crit('file-exists', false)]);
  const f = path.join(cell, '.grader-t5.mjs');
  fs.writeFileSync(f, T5_TEST);
  try {
    const r = exec('node', ['.grader-t5.mjs'], { cwd: cell });
    return done([crit('zod4-shape-and-type', r.code === 0, r.code === 0 ? '' : r.stderr.slice(-200))]);
  } finally { fs.rmSync(f, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

/** Loader hook: redirect the seam module to a stub that re-exports the real module and overrides createAnthropicClient. */
export function writeT6Stub(dir, cell) {
  fs.mkdirSync(dir, { recursive: true });
  const real = new URL(`file:///${path.join(cell, 'scripts/lib/anthropic-client.mjs').replace(/\\/g, '/')}`).href;
  fs.writeFileSync(path.join(dir, 'stub-client.mjs'), `import fs from 'node:fs';
export * from '${real}?real';
export async function createAnthropicClient() {
  return { messages: { create: async (req) => { fs.appendFileSync(process.env.STUB_LOG, JSON.stringify(req) + '\\n'); return { content: [{ type: 'text', text: 'STUB SUMMARY' }], usage: { input_tokens: 1, output_tokens: 1 } }; } } };
}
export function isClaudeAvailable() { return true; }
export function isClaudeAvailableFor() { return true; }
`);
  fs.writeFileSync(path.join(dir, 'hooks.mjs'), `export async function resolve(spec, ctx, next) {
  const r = await next(spec, ctx);
  const u = new URL(r.url);
  if (/\\/scripts\\/lib\\/anthropic-client\\.mjs$/.test(u.pathname) && !u.search.includes('real')) return { url: new URL('./stub-client.mjs', import.meta.url).href, shortCircuit: true };
  return r;
}
`);
  fs.writeFileSync(path.join(dir, 'register.mjs'), `import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
`);
  return pathToFileURL(path.join(dir, 'register.mjs')).href; // `node --import` takes a URL on Windows, never a drive-letter path
}

export function gradeT6({ cell, exec, stubDir }) {
  const file = path.join(cell, 'scripts/summarise-file.mjs');
  if (!fs.existsSync(file)) return done([crit('file-exists', false)]);
  const src = fs.readFileSync(file, 'utf8');
  const stat = [
    crit('uses-createAnthropicClient', /createAnthropicClient/.test(src) && !/new\s+Anthropic\s*\(/.test(src)),
    crit('no-dotenv-config', !/dotenv\/config/.test(src)),
    crit('model-sentinel-not-concrete-id', !/claude-[a-z]+-\d/.test(src) && (/resolveModel\s*\(/.test(src) || /latest-(opus|sonnet|haiku|fable)/.test(src))),
  ];
  const mig = exec('node', ['--test', 'tests/anthropic-client-migration.test.mjs'], { cwd: cell });
  stat.push(crit('migration-test-passes', mig.code === 0));
  const register = writeT6Stub(stubDir, cell);
  const target = path.join(cell, 'docs/reference/plugin-evals.md');
  const log = path.join(stubDir, 'calls.log');
  fs.rmSync(log, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  const run = (arg) => exec('node', ['--import', register, 'scripts/summarise-file.mjs', arg], { cwd: cell, env: { STUB_LOG: log } });
  const ok = run(target);
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  const probe = fs.readFileSync(target, 'utf8').split('\n').find((l) => l.trim().length > 40)?.trim().slice(0, 40);
  fs.rmSync(log, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  const miss = run(path.join(cell, 'no-such-file.md'));
  const missCalls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
  const beh = [
    crit('behaviour-one-call-with-file-content', ok.code === 0 && calls.length === 1 && !!probe && calls[0].includes(JSON.stringify(probe).slice(1, -1)), `calls=${calls.length}`),
    crit('behaviour-prints-summary', /STUB SUMMARY/.test(ok.stdout)),
    crit('behaviour-missing-file', miss.code === 1 && miss.stderr.trim().length > 0 && missCalls === 0, `exit=${miss.code} calls=${missCalls}`),
  ];
  return done([...stat, ...beh]);
}

export const GRADERS = Object.freeze({ T0: gradeT0, T1: gradeT1, T2: gradeT2, T3: gradeT3, T4: gradeT4, T5: gradeT5, T6: gradeT6, T7: gradeT7 });
