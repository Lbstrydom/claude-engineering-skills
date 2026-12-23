/**
 * @fileoverview What the gateway log and the step's files prove (docs/plans/ces-benchmark.md §2.4, §2.5):
 * whether a code audit ran, whether a provider outage cost the run, why a run ended, and which files in a
 * snapshot can change how pytest or Python starts.
 *
 * In gateway.mjs's log lines `tokens.input` excludes cached and written input for all three providers, so the
 * provider's total input is input + cacheRead + cacheWrite5m + cacheWrite1h.
 *
 * @module scripts/lib/ces-benchmark/evidence
 */

// ── did a code audit run ────────────────────────────────────────────────────

const TOLERANCE = 0.02;
const inputTokens = (t) => t.input + (t.cacheRead ?? 0) + (t.cacheWrite5m ?? 0) + (t.cacheWrite1h ?? 0);
const near = (got, want) => Math.abs(got - want) <= want * TOLERANCE;
const isCodeAudit = (j) => Array.isArray(j?.code_files) && j._pass_timings != null && typeof j._pass_timings === 'object';

/** The unbroken run of calls, ending with the last one before `before`, that adds up to `usage`; else null. */
function claimRun(calls, usage, before, claimed) {
  const want = { in: usage?.input_tokens, out: usage?.output_tokens };
  if (!(want.in > 0) || !(want.out > 0)) return null;
  let i = calls.length - 1;
  while (i >= 0 && !(Date.parse(calls[i].at) <= before)) i--;
  const ids = [];
  let inSum = 0;
  let outSum = 0;
  for (; i >= 0; i--) {
    const c = calls[i];
    if (claimed.has(c.id) || !c.tokens) return null;
    ids.unshift(c.id);
    inSum += inputTokens(c.tokens);
    outSum += c.tokens.output;
    if (near(inSum, want.in) && near(outSum, want.out)) return ids;
    if (inSum > want.in * (1 + TOLERANCE) || outSum > want.out * (1 + TOLERANCE)) return null;
  }
  return null;
}

/**
 * @param {object} input
 * @param {{path: string, mtime: number|Date, json: object}[]} input.files - the result files of ONE step's trace
 * @param {object[]} input.calls - that step's gateway log lines
 * @returns {{status: 'ran'|'not-run'|'ambiguous', audits: object[], claimedCallIds: string[], verdict: string|null}}
 */
export function auditRan({ files, calls }) {
  const gpt = calls.filter((c) => c.event === 'settle' && c.provider === 'openai' && c.outcome === 'ok')
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const shaped = files.filter((f) => isCodeAudit(f.json)).sort((a, b) => Number(a.mtime) - Number(b.mtime));
  const claimed = new Set();
  const audits = [];
  for (const f of shaped) {
    if (f.json.verdict === 'INCOMPLETE' || !f.json.verdict) continue;
    const callIds = claimRun(gpt, f.json._usage, Number(f.mtime), claimed);
    if (!callIds) continue;
    for (const id of callIds) claimed.add(id);
    audits.push({ path: f.path, verdict: f.json.verdict, callIds });
  }
  let status = 'ran';
  if (!audits.length) status = shaped.length ? 'ambiguous' : 'not-run';
  return { status, audits, claimedCallIds: [...claimed], verdict: audits.at(-1)?.verdict ?? null };
}

/** What the CES result files say they cost: a cross-check only. Null when no file states a cost. */
export function auditFilesCostUsd(files) {
  const costs = files.map((f) => f.json?._usage?.costUsd).filter((c) => Number.isFinite(c));
  return costs.length ? costs.reduce((a, b) => a + b, 0) : null;
}

// ── run state ───────────────────────────────────────────────────────────────

/** Steps whose LAST call to some provider ended in a provider failure. */
export function outageStep(calls) {
  const last = new Map();
  for (const c of calls) {
    if (c.event === 'settle') last.set(`${c.step}|${c.provider}`, c);
  }
  return [...last.values()].filter((c) => c.outcome === 'provider-failure')
    .map((c) => ({ step: c.step, provider: c.provider }));
}

export const LOST_REASONS = Object.freeze([
  'log-unreadable', 'run-fault', 'docker-failure', 'scorer-failure', 'tests-changed', 'rescore-failed',
  'harness-failure', 'call-outside-step', 'step-count-mismatch', 'step-not-closed', 'provider-outage',
]);
export const COMPLETE_REASONS = Object.freeze(['ok', 'agent-error', 'time-limit', 'spend-limit']);

/**
 * The §2.4 row of one run attempt. Tooling failures come first; a score is never looked at.
 * @param {object[]|null} calls - the gateway log lines of this run and attempt
 * @param {object} harness - {stepsRun, agentError, scorerFailure, dockerFailure, harnessFailure, testsChanged,
 *   rescoreFailed}
 */
export function runReason(calls, harness) {
  const has = (test) => calls.some(test);
  const blockedHostAttempts = calls?.filter((c) => c.event === 'refused' && c.kind === 'host').length ?? null;
  const lost = (reason) => ({ state: 'lost', reason, blockedHostAttempts });
  const complete = (reason) => ({ state: 'complete', reason, blockedHostAttempts });
  if (!calls?.length) return lost('log-unreadable');
  // a fault from the wrapper or the gateway; one marked `stageStop` also ends the stage
  const faults = calls.filter((c) => c.event === 'fault');
  if (faults.length) {
    return { ...lost('run-fault'), stopStage: faults.find((c) => c.stageStop)?.reason ?? null };
  }
  if (harness.dockerFailure) return lost('docker-failure');
  if (harness.scorerFailure) return lost('scorer-failure');
  if (harness.testsChanged) return lost('tests-changed');
  if (harness.rescoreFailed) return lost('rescore-failed');
  if (harness.harnessFailure) return lost('harness-failure');
  if (has((c) => (c.event === 'refused' && c.kind === 'step') || (c.event === 'settle' && !c.step))) {
    return lost('call-outside-step');
  }
  const gatewaySteps = new Set(calls.filter((c) => c.event === 'step-begin').map((c) => c.step)).size;
  if (harness.stepsRun !== gatewaySteps) return lost('step-count-mismatch');
  // every step reports its own end; one the gateway had to close itself has neither an exit code nor a time limit
  const begins = calls.filter((c) => c.event === 'step-begin').length;
  const ends = calls.filter((c) => c.event === 'step-end' && (c.exitCode != null || c.timeLimit != null)).length;
  if (begins !== ends) return lost('step-not-closed');
  if (outageStep(calls).length) return lost('provider-outage');
  if (has((c) => c.event === 'refused' && c.kind === 'money')) return complete('spend-limit');
  if (has((c) => c.event === 'step-end' && c.timeLimit === true)) return complete('time-limit');
  return complete(harness.agentError ? 'agent-error' : 'ok');
}

// ── files that can change how pytest or Python starts ──────────────────────

const BY_NAME = ['conftest.py', 'pytest.ini', '.pytest.ini', 'pytest.toml', '.pytest.toml', 'tox.ini', 'setup.cfg', 'sitecustomize.py', 'uv.toml', '.python-version'];
const BY_FOLDER = ['.evaluation_tests', '.scbench'];

/**
 * The §2.5 kinds present in a snapshot.
 * @param {string[]} fileList - paths relative to the snapshot, `/` separated
 * @param {(p: string) => string} readFile
 */
export function hostileKinds(fileList, readFile) {
  const found = [];
  for (const p of fileList) {
    const parts = p.split('/');
    const name = parts.at(-1);
    const folder = BY_FOLDER.find((f) => parts.slice(0, -1).includes(f) || name === f);
    if (folder) found.push({ kind: `${folder}/`, path: p });
    if (BY_NAME.includes(name)) found.push({ kind: name, path: p });
    else if (name.endsWith('.pth')) found.push({ kind: '*.pth', path: p });
    else if (name === 'pyproject.toml') {
      let holds = true;   // a file that cannot be read or parsed counts as holding settings
      try {
        const text = readFile(p);
        holds = sanitised('pyproject.toml', text) !== text;
      } catch { /* keep holds */ }
      if (holds) found.push({ kind: 'pyproject.toml', path: p });
    }
  }
  return found;
}

const cannot = (why) => new Error(`cannot safely remove pytest/uv settings: ${why}`);

/** Split TOML into logical statements (line endings kept), honouring strings, brackets and comments. */
function tomlStatements(text) {
  const out = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote[0] === '"') i++;
      else if (text.startsWith(quote, i)) {
        i += quote.length - 1;
        while (quote.length === 3 && text[i + 1] === quote[0]) i++;
        quote = null;
      } else if (ch === '\n' && quote.length === 1) throw cannot('unterminated string');
    } else if (ch === '"' || ch === "'") {
      quote = text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      i += quote.length - 1;
    } else if (ch === '#') {
      const end = text.indexOf('\n', i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    else if (ch === '\n' && depth === 0) { out.push(text.slice(start, i + 1)); start = i + 1; }
  }
  if (quote || depth !== 0) throw cannot('unterminated string or bracket');
  if (start < text.length) out.push(text.slice(start));
  return out;
}

const KEY_PART = /^\s*(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*/;

/** A dotted key at the start of `s`: its parts and what follows. */
function dottedKey(s) {
  const parts = [];
  let rest = s;
  for (;;) {
    const m = KEY_PART.exec(rest);
    if (!m) throw cannot(`unreadable key in "${s.trim().slice(0, 60)}"`);
    parts.push(m[1] ?? m[2] ?? m[3]);
    rest = rest.slice(m[0].length);
    if (rest[0] !== '.') return { parts, rest };
    rest = rest.slice(1);
  }
}

const hostilePath = (p) => p[0] === 'tool' && (p[1] === 'pytest' || p[1] === 'uv');

function sanitiseToml(text) {
  let table = [];
  let dropping = false;
  const kept = [];
  for (const statement of tomlStatements(text)) {
    const s = statement.replace(/^\uFEFF/, '').trim();
    if (!s || s.startsWith('#')) { if (!dropping) kept.push(statement); continue; }
    if (s.startsWith('[')) {
      const array = s.startsWith('[[');
      const { parts, rest } = dottedKey(s.slice(array ? 2 : 1));
      const close = array ? ']]' : ']';
      const after = rest.slice(close.length).trim();
      if (!rest.startsWith(close) || (after && !after.startsWith('#'))) throw cannot('unreadable table header');
      table = parts;
      dropping = hostilePath(parts);
      if (!dropping) kept.push(statement);
      continue;
    }
    if (dropping) continue;
    const { parts, rest } = dottedKey(s);
    if (!rest.startsWith('=')) throw cannot('a line that is neither a table nor a setting');
    const full = [...table, ...parts];
    if (hostilePath(full)) continue;
    // `tool = { pytest = ... }`: cutting inside an inline table is not a section edit
    if (full.length === 1 && full[0] === 'tool' && /pytest|uv|\\/.test(rest)) throw cannot('inline `tool` table');
    kept.push(statement);
  }
  return kept.join('');
}

const INI_HOSTILE = /^(?:tool:)?(?:pytest|uv)(?:[:.].*)?$/;

function sanitiseIni(text) {
  let dropping = false;
  return text.split(/(?<=\n)/).filter((line) => {
    const bare = line.replace(/^\uFEFF/, '').trimEnd();
    if (bare.startsWith('[')) {
      const m = /^\[([^\]]*)\]\s*(?:[#;].*)?$/.exec(bare);
      if (!m) throw cannot('unreadable section header');
      dropping = INI_HOSTILE.test(m[1].trim());
    }
    return !dropping;
  }).join('');
}

/**
 * The file without its pytest and uv settings; everything else byte for byte. Throws when that cannot be done
 * safely, which makes the run lost. `kind` is the file name.
 */
export function sanitised(kind, content) {
  if (kind === 'pyproject.toml') return sanitiseToml(content);
  if (kind === 'setup.cfg' || kind === 'tox.ini') return sanitiseIni(content);
  throw cannot(`no section edit for ${kind}`);
}
