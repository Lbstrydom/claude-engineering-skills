/**
 * @fileoverview The record of the last MEASURED `arch:drift` run for one repo
 * (docs/plans/drift-new-copies-rule.md section 2.5).
 *
 * One small file per repo in the user's home, replaced on each measured run. An unmeasured
 * or failed run writes nothing, so the file always means "the last time this was really
 * measured". `scripts/drift-run-check.mjs` reads it to notice a job that never started.
 *
 * This module is the one owner of the file's path and shape. The folder is injectable, and
 * a spawned CLI can be pointed elsewhere with `AUDIT_LOOP_DRIFT_RUNS_DIR`, so no test has to
 * touch the real home folder.
 *
 * @module scripts/lib/symbol-index/drift-run-record
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteFileSync } from '../file-io.mjs';

export const DRIFT_RUN_VERSION = 1;
/** A run was measured only if it ended in one of these; UNKNOWN and UNMEASURED are not runs. */
export const MEASURED_STATUSES = Object.freeze(['GREEN', 'AMBER', 'RED']);
/** Overrides the folder; read only by {@link defaultDriftRunsDir}. */
export const DRIFT_RUNS_DIR_ENV = 'AUDIT_LOOP_DRIFT_RUNS_DIR';

/** `~/.audit-loop/drift-runs`, or the override. */
export function defaultDriftRunsDir({ env = process.env, home = os.homedir() } = {}) {
  const override = env[DRIFT_RUNS_DIR_ENV];
  return override ? override : path.join(home, '.audit-loop', 'drift-runs');
}

/** `owner/repo` -> `owner%2Frepo.json`: one file per name, and no name can climb out of the folder. */
export function driftRunFile(dir, repo) {
  return path.join(dir, `${encodeURIComponent(repo).replaceAll('*', '%2A')}.json`);
}

/**
 * Write the record. Never throws: a failed write is reported to the caller, which warns and
 * keeps its own result.
 * @returns {{ok: true, file: string} | {ok: false, error: string}}
 */
export function writeDriftRun({ dir, repo, status, refreshId, commitSha, now = new Date() }) {
  const file = driftRunFile(dir, repo);
  if (!MEASURED_STATUSES.includes(status)) return { ok: false, error: `status ${status} is not a measured result` };
  try {
    const record = {
      schemaVersion: DRIFT_RUN_VERSION, repo, finishedAt: now.toISOString(),
      status, refreshId: refreshId ?? null, commitSha: commitSha ?? null,
    };
    atomicWriteFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * @returns {{state: 'missing', file: string}
 *   | {state: 'ok', file: string, record: {repo: string, finishedAt: string, status: string, refreshId: string|null, commitSha: string|null}}
 *   | {state: 'unreadable', file: string, reason: string}}
 */
export function readDriftRun({ dir, repo }) {
  const file = driftRunFile(dir, repo);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { state: 'missing', file };
    return { state: 'unreadable', file, reason: err.message };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { state: 'unreadable', file, reason: `not valid JSON (${err.message})` };
  }
  if (!raw || typeof raw !== 'object' || raw.schemaVersion !== DRIFT_RUN_VERSION) {
    return { state: 'unreadable', file, reason: 'unknown shape or schemaVersion' };
  }
  if (typeof raw.repo !== 'string' || !MEASURED_STATUSES.includes(raw.status) || !Number.isFinite(Date.parse(raw.finishedAt))) {
    return { state: 'unreadable', file, reason: 'missing repo, a measured status or a valid finishedAt' };
  }
  // A copied or hand-edited file must not vouch for another repo.
  if (raw.repo !== repo) return { state: 'unreadable', file, reason: `it records ${JSON.stringify(raw.repo)}, not ${JSON.stringify(repo)}` };
  return { state: 'ok', file, record: raw };
}
