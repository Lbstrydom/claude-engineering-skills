/**
 * @fileoverview Problem selection, content hashes, the frozen contract and the scoring access record
 * (docs/plans/ces-benchmark.md §2.4, C2). Nothing here reads a clock into the contract hash: `frozenOn` is stored
 * beside the hash and ignored when two contracts are compared, so freezing again on the same inputs is a no-op.
 *
 * @module scripts/lib/ces-benchmark/freeze
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicWriteFileSync } from '../file-io.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Problems with 3-6 steps, without the known-issue ones and without `file_backup`: name -> steps, by difficulty. */
export const CATALOGUE = Object.freeze({
  easy: Object.freeze({
    cfgpipe: 6, code_search: 5, env_manager: 5, etl_pipeline: 5, l2m: 5, migrate_configs: 5, textdrop: 6, xjq: 5,
  }),
  medium: Object.freeze({
    database_migration: 5, dynamic_config_service_api: 4, eve_jump_planner: 3, eve_route_planner: 3,
    file_query_tool: 5, layered_config_synthesizer: 4, log_query: 5, mvvault: 6, pwd_manager: 5, trajectory_api: 5,
  }),
  hard: Object.freeze({ dag_execution: 3, metric_transform_lang: 5, rejector: 5, sith: 6 }),
});

/** The first N of each difficulty in seeded-hash order (same rule as docs/research/ces-benchmark/power-sim.mjs). */
export function selectProblems(catalogue, salt, quotas = { easy: 3, medium: 4, hard: 3 }) {
  const out = [];
  for (const [difficulty, n] of Object.entries(quotas)) {
    const names = Object.keys(catalogue[difficulty] ?? {});
    if (names.length < n) throw new Error(`selectProblems: only ${names.length} ${difficulty} problems, ${n} needed`);
    names.sort((a, b) => byCode(sha256(`${salt}:${a}`), sha256(`${salt}:${b}`)));
    for (const name of names.slice(0, n)) out.push({ name, difficulty, steps: catalogue[difficulty][name] });
  }
  return out;
}

/**
 * SHA-256 over the sorted relative paths and bytes under `dir/sub`. Each part is length-prefixed, so moving bytes
 * from a name into a file changes the hash. A missing or empty tree throws: its hash would prove nothing.
 */
export function hashTree(dir, sub = '') {
  const root = path.join(dir, sub);
  const files = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) files.push(r);
      else throw new Error(`hashTree: not a plain file or folder: ${r}`);
    }
  };
  walk('');
  if (!files.length) throw new Error(`hashTree: no files under ${root}`);
  const h = createHash('sha256');
  for (const f of files.sort(byCode)) {
    const bytes = fs.readFileSync(path.join(root, f));
    h.update(`${Buffer.byteLength(f)}:${f}:${bytes.length}:`).update(bytes);
  }
  return h.digest('hex');
}

/** JSON with object keys sorted at every level. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort(byCode);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

const contractHash = ({ hash, frozenOn, ...body }) => sha256(canonical(body));

/** Build the contract. Throws unless every required Stage 0 check is present and every check passed. */
export function buildContract({ settings, problemHashes, testsHashes, fileHashes, stage0, scoreChangingKinds,
  requiredChecks, frozenOn = null }) {
  if (!requiredChecks?.length) throw new Error('buildContract: the list of required Stage 0 checks is empty');
  if (!Array.isArray(stage0)) throw new Error('buildContract: Stage 0 results must be a list');
  const seen = new Set(stage0.map((c) => c.id));
  const missing = requiredChecks.filter((id) => !seen.has(id));
  if (missing.length) throw new Error(`buildContract: Stage 0 checks missing: ${missing.join(', ')}`);
  const failed = stage0.filter((c) => c.status !== 'pass').map((c) => `${c.id}=${c.status}`);
  if (failed.length) throw new Error(`buildContract: Stage 0 checks not passed: ${failed.join(', ')}`);
  for (const [name, v] of Object.entries({ settings, problemHashes, testsHashes, fileHashes, scoreChangingKinds })) {
    if (v == null) throw new Error(`buildContract: ${name} is missing`);
  }
  const names = Object.keys(problemHashes).sort(byCode);
  if (!names.length || canonical(names) !== canonical(Object.keys(testsHashes).sort(byCode))) {
    throw new Error('buildContract: problemHashes and testsHashes must name the same problems, at least one');
  }
  const body = {
    contractEpoch: settings.contractEpoch, settings, problemHashes, testsHashes, fileHashes,
    stage0Hash: sha256(canonical([...stage0].sort((a, b) => byCode(a.id, b.id)))),
    scoreChangingKinds: [...scoreChangingKinds].sort(byCode),
  };
  return { ...body, frozenOn, hash: contractHash(body) };
}

/** Paths at which two values differ, e.g. `problemHashes.sith`. */
function differences(a, b, at = '') {
  if (canonical(a) === canonical(b)) return [];
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(a) || !isObj(b)) return [at];
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(byCode);
  return keys.flatMap((k) => differences(a[k], b[k], at ? `${at}.${k}` : k));
}

/** Named differences between the frozen file and `current` (all or part of a contract). Empty means unchanged. */
export function verifyContract(file, current) {
  let frozen;
  try { frozen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    return [`freeze.json:${e.code === 'ENOENT' ? 'missing' : 'unreadable'}`];
  }
  const out = contractHash(frozen) === frozen.hash ? [] : ['freeze.json:edited'];
  for (const [k, v] of Object.entries(current)) {
    if (k !== 'frozenOn' && k !== 'hash') out.push(...differences(frozen[k], v, k));
  }
  return out;
}

/** Write once. The same contract again changes nothing; any other one throws. */
export function freezeContract(file, contract) {
  if (contractHash(contract) !== contract.hash) throw new Error('freezeContract: the contract hash does not match');
  if (!fs.existsSync(file)) {
    atomicWriteFileSync(file, `${JSON.stringify(contract, null, 2)}\n`, { exclusive: true });
    return { written: true };
  }
  const { frozenOn, hash, ...body } = contract;
  const diff = verifyContract(file, body);
  if (diff.length) throw new Error(`freeze.json already holds another contract: ${diff.join(', ')}`);
  return { written: false };
}

/** Append one fsynced JSON line. */
export function appendLine(file, entry) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, `${JSON.stringify(entry)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

const ACCESS_FIELDS = ['at', 'runId', 'attempt', 'epoch', 'freezeHash'];

/** One line per scoring run (C2). */
export function appendAccess(file, entry) {
  const missing = ACCESS_FIELDS.filter((k) => entry[k] == null || entry[k] === '');
  if (missing.length) throw new Error(`appendAccess: missing ${missing.join(', ')}`);
  appendLine(file, Object.fromEntries(ACCESS_FIELDS.map((k) => [k, entry[k]])));
}

/**
 * Check the access record against the scoring runs that happened, in order: `expectedRuns` is [{runId, attempt}],
 * one item per scoring run (repeat an item for a re-score). `lines` are raw text lines or parsed objects.
 * Returns the named problems; an empty list means the record is complete.
 */
export function checkAccessLog(lines, { freezeHash, expectedRuns, epoch = 1 }) {
  const problems = [];
  const seen = [];
  let last = -Infinity;
  lines.filter((l) => typeof l !== 'string' || l.trim()).forEach((line, i) => {
    let e = line;
    if (typeof line === 'string') {
      try { e = JSON.parse(line); } catch { problems.push(`unreadable:line ${i + 1}`); return; }
    }
    const t = Date.parse(e?.at);
    if (ACCESS_FIELDS.some((k) => e?.[k] == null) || !Number.isFinite(t)) {
      problems.push(`incomplete:line ${i + 1}`);
      return;
    }
    if (e.freezeHash !== freezeHash) problems.push(`wrong-freeze-hash:line ${i + 1}`);
    if (e.epoch !== epoch) problems.push(`wrong-epoch:line ${i + 1}`);
    if (t < last) problems.push(`out-of-order:line ${i + 1}`);
    last = Math.max(last, t);
    seen.push(`${e.runId}#${e.attempt}`);
  });
  const expected = expectedRuns.map((r) => `${r.runId}#${r.attempt}`);
  const left = [...seen];
  const found = [];
  for (const id of expected) {
    const i = left.indexOf(id);
    if (i < 0) problems.push(`missing:${id}`);
    else { left.splice(i, 1); found.push(id); }
  }
  for (const id of left) problems.push(`unexpected:${id}`);
  const inLog = [...seen];
  for (const id of left) inLog.splice(inLog.lastIndexOf(id), 1);
  if (canonical(inLog) !== canonical(found)) problems.push('out-of-order:runs');
  return problems;
}
