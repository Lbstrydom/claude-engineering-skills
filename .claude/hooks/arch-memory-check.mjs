#!/usr/bin/env node
/**
 * @fileoverview UserPromptSubmit hook for architectural memory. A prompt that reads like an ad-hoc fix or feature
 * request ("fix X", "add a Y") gets the symbol index's near-duplicates and the repo's open friction notes added to the
 * model's context, because such a prompt otherwise goes past the /plan skills.
 *
 * Contract:
 *   - stdin: the host's event envelope (`prompt` or `user_prompt`); text that is not JSON is taken as the prompt
 *   - stdout: the added context, in the shape the host reads (`hook-host.mjs` `formatPromptContext`)
 *   - exit 0: always. A prompt is never blocked.
 *
 * Test mode: `--prompt "<text>"` instead of stdin; `--dry-run` prints the detected intent and runs no query.
 *
 * Cost: one embed and one store query per matching prompt. `ARCH_MEMORY_HOOK_DISABLE=1` turns the hook off.
 * `ARCH_MEMORY_TIMEOUT_MS` can only LOWER the per-query time limit (tests).
 *
 * @module .claude/hooks/arch-memory-check
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Each query's limit. */
const QUERY_TIMEOUT_MS = 8000;
/** No query runs past this point of the hook's own life: the registered timeout is 12 s, and start-up and output need the rest. */
const DEADLINE_MS = 10500;

const INSTALL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The tooling root in the source repo, then in a consumer. */
const TOOLING_DIRS = Object.freeze([['scripts'], ['scripts', '.claude-skills']]);

/** ASCII white space, the `[[:space:]]` of the intent patterns. */
const S = '[ \\t\\n\\v\\f\\r]';
const LEADING_SPACE = new RegExp(`^${S}+`);
const POLITENESS = new RegExp(`^(please${S}+|could you${S}+|can you${S}+|would you${S}+|i (need|want)${S}+(you${S}+to${S}+)?|let'?s${S}+|let us${S}+)`);
const VERBS = ['fix', 'add', 'implement', 'create', 'build', 'write', 'refactor', 'make', 'wire', 'hook', 'introduce', 'replace', 'extend', 'bolt']
  .map((verb) => [verb, new RegExp(verb === 'write' ? `^write${S}+(a|an|the)${S}` : `^${verb}${S}`)]);
const QUESTION_STARTS = ['what', 'why', 'how', 'where', 'when', 'who', 'explain', 'show me', 'tell me', 'does', 'can you explain'];

/** Text as Git Bash's command substitution returns it: no NULs, no trailing line ends (LF or CRLF). */
function trimCaptured(text) {
  const clean = text.replaceAll('\0', '');
  let end = clean.length;
  while (end > 0 && clean[end - 1] === '\n') end -= clean[end - 2] === '\r' ? 2 : 1;
  return clean.slice(0, end);
}

/** The first `limit` BYTES of the text, never cutting a character in half. */
function headBytes(text, limit) {
  // A character is at least one byte, so nothing past `limit` characters can be kept.
  const head = text.slice(0, limit);
  const bytes = Buffer.from(head, 'utf8');
  if (bytes.length <= limit) return head;
  let end = limit;
  while (end > 0 && (bytes[end] & 0xC0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

/** The imperative verb that opens the prompt, or '' when it opens with none or reads like a question. */
function detectIntent(prompt) {
  const lower = trimCaptured(headBytes(prompt, 300).replace(/[A-Z]/g, (c) => c.toLowerCase()));
  if (lower.includes('?')) return '';
  const stripped = trimCaptured(lower.split('\n')
    .map((line) => line.replace(LEADING_SPACE, '').replace(POLITENESS, ''))
    .join('\n'));
  if (QUESTION_STARTS.some((start) => stripped.startsWith(start))) return '';
  return VERBS.find(([, pattern]) => pattern.test(stripped))?.[0] ?? '';
}

function parseArgs(argv) {
  const args = { prompt: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--prompt') args.prompt = argv[++i] ?? '';
    else if (argv[i] === '--dry-run') args.dryRun = true;
  }
  return args;
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return trimCaptured(Buffer.concat(chunks).toString('utf8'));
}

/** @returns {{prompt: string, event: unknown}} `event` is null when stdin is not JSON */
function readEnvelope(raw) {
  try {
    const event = JSON.parse(raw);
    const prompt = event.prompt || event.user_prompt || '';
    return { prompt: typeof prompt === 'string' ? prompt : raw, event };
  } catch {
    return { prompt: raw, event: null };
  }
}

/** How to word the output for the host that sent the event; plain text when the host library cannot say. */
async function hostFormatter(event) {
  for (const dir of TOOLING_DIRS) {
    try {
      const lib = await import(pathToFileURL(path.join(INSTALL_ROOT, ...dir, 'lib', 'hook-host.mjs')).href);
      if (typeof lib.detectHookHost !== 'function' || typeof lib.formatPromptContext !== 'function') continue;
      const host = lib.detectHookHost(event);
      return (text) => lib.formatPromptContext(host, text);
    } catch { /* absent or broken: try the next layout */ }
  }
  process.stderr.write('  [arch-memory-check] hook-host unavailable — legacy Claude path\n');
  return (text) => text;
}

// @duplicate-justification: target=scripts/lib/sync-manifest.mjs:findRepoRoot reason=a hook must run in a tree whose libraries are missing or half-updated, so it stays import-free
function repoRoot() {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 3000 });
    return trimCaptured(top) || process.cwd();
  } catch {
    return process.cwd();
  }
}

/** The cross-skill CLI under the working repo, or null when architectural memory is not installed there. */
function findCrossSkill(root) {
  for (const dir of TOOLING_DIRS) {
    const file = path.join(root, ...dir, 'cross-skill.mjs');
    try {
      if (fs.statSync(file).isFile()) return { file, refreshCli: [...dir, 'symbol-index', 'refresh.mjs'].join('/') };
    } catch { /* try the next layout */ }
  }
  return null;
}

function queryTimeoutMs() {
  const override = Number(process.env.ARCH_MEMORY_TIMEOUT_MS);
  const limit = Math.min(QUERY_TIMEOUT_MS, Math.max(1, DEADLINE_MS - performance.now()));
  return override > 0 ? Math.min(override, limit) : limit;
}

/** One query's stdout: whatever arrived before it ended or hit the time limit. Never rejects. */
function runQuery(cli, command, payload) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [cli, command, '--stdin'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      resolve('');
      return;
    }
    const chunks = [];
    let timer;
    const done = () => {
      clearTimeout(timer);
      // Not only on a timeout: a grandchild holding the pipe open must not keep this hook alive.
      child.stdout.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    timer = setTimeout(() => { child.kill('SIGKILL'); done(); }, queryTimeoutMs());
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', done);
    child.on('close', done);
    // The prompt goes in on stdin: a command line can be listed by other users of the machine.
    child.stdin.on('error', () => { /* the query ended without reading it */ });
    child.stdin.end(JSON.stringify(payload));
  });
}

const cell = (value) => value.replace(/\|/g, '\\|');

/** A query answer as a block of lines; '' when it is unusable or the block has nothing to say. */
function renderAnswer(json, render) {
  try {
    const answer = JSON.parse(json);
    if (!answer || answer.ok === false) return '';
    const lines = render(answer, answer.records || []);
    return lines ? `${lines.join('\n')}\n` : '';
  } catch {
    return '';
  }
}

function candidateRow(record) {
  const sim = (Number(record.similarityScore || 0)).toFixed(2);
  const symbol = cell(record.symbolName || '');
  const file = cell((record.filePath || '') + (record.startLine ? `:${record.startLine}` : ''));
  const recommendation = cell(record.recommendation || 'review');
  const purpose = cell(String(record.purposeSummary || '').slice(0, 100)).replace(/\n/g, ' ');
  return `| ${sim} | \`${symbol}\` | \`${file}\` | **${recommendation}** | ${purpose} |`;
}

function neighbourhoodBody(answer, records, refreshCli) {
  if (answer.cloud === false) {
    return ['> Cloud store offline — no neighbourhood lookup performed.',
      '> Recommend `npm run arch:refresh` to enable for future fixes.'];
  }
  // The store is ONLINE and this repo has no row: nothing was compared, which is neither "offline" nor "nothing similar".
  if (answer.repoRegistered === false) {
    return ['> Cloud store connected, but this repo is not registered in it — nothing was compared.',
      `> Index it with \`node ${refreshCli}\`; until then do not read this as "no similar code".`];
  }
  // An index that cannot vouch for this repo: an empty list is not an answer.
  if (records.length === 0 && answer.coverage && answer.coverage.status !== 'verified') {
    const reason = answer.coverage.reason ? ` (${answer.coverage.reason})` : '';
    return [`> Index coverage is ${answer.coverage.status}${reason} — nothing reliable was compared. ${answer.hint || ''}`,
      '> Do NOT read this as greenfield; search the repo directly before writing new code.'];
  }
  if (records.length === 0) {
    return [`> No near-duplicates in symbol-index for this intent.${answer.hint ? ` ${answer.hint}` : ''}`,
      '> Proceed; this looks like greenfield work for the asked scope.'];
  }
  return [`> Top ${records.length} candidates from symbol-index. **Open these before writing new code.**`,
    '',
    '| Sim | Symbol | Path | Recommendation | Purpose |',
    '| --- | --- | --- | --- | --- |',
    ...records.slice(0, 5).map(candidateRow),
    '',
    '_A `precedent` band means existing code occupies this space — read it, then say in your reply whether you are reusing, extending, or writing a sibling and why. The band does not decide that for you. `review` = nothing cleared the repo noise floor; `unscored` = no embedding, so nothing was compared. To suppress per-prompt: `ARCH_MEMORY_HOOK_DISABLE=1`._'];
}

function neighbourhoodBlock(answer, records, refreshCli) {
  return ['\n---', '**Architectural-memory consultation** (auto-fired by intent verb in prompt)', '',
    ...neighbourhoodBody(answer, records, refreshCli)];
}

/** Silent when there is nothing relevant. */
function frictionBlock(answer, records) {
  if (answer.cloud === false || records.length === 0) return null;
  const rows = records.slice(0, 2).map((record) => {
    const title = cell(String(record.title || '').slice(0, 120)).replace(/\n/g, ' ');
    return `| ${cell(String(record.cost || 'M'))} | \`${cell(String(record.memory_name || ''))}\` | ${title} |`;
  });
  return ['\n---', '**Relevant prior friction** (recurring papercuts in THIS repo matching your intent)', '',
    '| Cost | Note | Title |', '| --- | --- | --- |', ...rows, '',
    '_You hit these before. Avoid re-living them; if this work resolves one, `/ship-checked` will offer to link the fix._'];
}

/** Both queries side by side, so one that hangs costs the other neither its answer nor its time. */
async function consult(prompt, crossSkill) {
  const query = trimCaptured(headBytes(prompt, 1000));
  const [neighbourhood, friction] = await Promise.all([
    runQuery(crossSkill.file, 'get-neighbourhood', { targetPaths: [], intentDescription: query, k: 5 }),
    // The command records what it returned (.audit/friction-injected.jsonl), so /ship-checked can offer closure later.
    runQuery(crossSkill.file, 'get-friction-neighbourhood', { prompt: query, k: 2 }),
  ]);
  return renderAnswer(neighbourhood, (answer, records) => neighbourhoodBlock(answer, records, crossSkill.refreshCli))
    + renderAnswer(friction, frictionBlock);
}

/** @returns {Promise<string>} what to write to stdout */
async function run() {
  if (process.env.ARCH_MEMORY_HOOK_DISABLE === '1') return '';
  const args = parseArgs(process.argv.slice(2));
  const stdin = args.prompt ? '' : await readStdin();
  const envelope = stdin ? readEnvelope(stdin) : { prompt: args.prompt, event: null };
  const prompt = trimCaptured(envelope.prompt);
  const intent = prompt ? detectIntent(prompt) : '';
  if (!intent) return '';
  if (args.dryRun) return `INTENT_DETECTED: ${intent}\nPROMPT_HEAD: ${trimCaptured(headBytes(prompt, 120))}\n`;

  const format = stdin ? await hostFormatter(envelope.event) : (text) => text;
  const crossSkill = findCrossSkill(repoRoot());
  return crossSkill ? format(await consult(prompt, crossSkill)) : '';
}

run()
  .catch(() => '')
  // Write callback: process.exit() can end the process before piped stdout has flushed.
  .then((out) => process.stdout.write(out, () => process.exit(0)));
